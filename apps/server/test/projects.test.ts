import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { projectDtoSchema } from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { openAccess } from './helpers/auth.js';
import { GitHubError, type GitHubClient } from '../src/credentials/github.js';
import { Vault } from '../src/credentials/vault.js';
import type { Database } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import type { BootstrapInput } from '../src/projects/bootstrap.js';
import { createProjectPaths } from '../src/projects/paths.js';
import { createProjectService, type ProjectService } from '../src/projects/service.js';

const TOKEN = 'github_pat_11ROUTETESTTOKEN0000000000';
const vault = new Vault(randomBytes(32));
const body = {
  name: 'Mi Tienda',
  repoUrl: 'https://github.com/acme/tienda',
  token: TOKEN,
};

let root: string;
let db: Database;
let github: GitHubClient;
let bootstrapCalls: BootstrapInput[];
let bootstrapResult: () => Promise<void>;
let service: ProjectService;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'devpod-projects-'));
  db = new BetterSqlite3(':memory:');
  db.pragma('foreign_keys = ON');
  migrate(db);
  github = { verifyPushAccess: async () => ({ defaultBranch: 'main', private: true }) };
  bootstrapCalls = [];
  bootstrapResult = async () => undefined;
  service = createProjectService({
    db,
    vault,
    paths: createProjectPaths(root),
    github: { verifyPushAccess: (repo, token) => github.verifyPushAccess(repo, token) },
    bootstrap: async (input) => {
      bootstrapCalls.push(input);
      await bootstrapResult();
      return { initializedEmptyRepo: false, graphifyCommit: true, headCommit: 'a'.repeat(40) };
    },
    author: { name: 'a', email: 'a@a' },
  });
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const post = (payload: unknown) =>
  buildApp({ auth: openAccess, projects: service }).inject({
    method: 'POST',
    url: '/api/projects',
    payload: payload as object,
  });

describe('POST /api/projects', () => {
  it('creates the project, stores the token encrypted and bootstraps it', async () => {
    const res = await post({ ...body, coolifyAppUuid: 'abc123', workflowMode: 'spec' });
    expect(res.statusCode).toBe(202);
    const project = projectDtoSchema.parse(res.json());
    expect(project).toMatchObject({
      slug: 'mi-tienda',
      name: 'Mi Tienda',
      repoUrl: 'https://github.com/acme/tienda.git',
      previewBranch: 'preview',
      coolifyAppUuid: 'abc123',
      workflowMode: 'spec',
      status: 'creating',
    });
    expect(res.body).not.toContain(TOKEN);

    expect(bootstrapCalls).toHaveLength(1);
    expect(bootstrapCalls[0]).toMatchObject({
      dir: join(root, 'mi-tienda'),
      cloneUrl: 'https://github.com/acme/tienda.git',
      token: TOKEN,
      projectName: 'Mi Tienda',
    });

    const row = db
      .prepare<[string], { ciphertext: Buffer; iv: Buffer; auth_tag: Buffer; key_version: number }>(
        'SELECT ciphertext, iv, auth_tag, key_version FROM credentials WHERE project_id = ?',
      )
      .get(project.id);
    if (!row) throw new Error('credential row missing');
    expect(row.ciphertext.toString('utf8')).not.toContain('github_pat');
    const secret = {
      ciphertext: row.ciphertext,
      iv: row.iv,
      authTag: row.auth_tag,
      keyVersion: row.key_version,
    };
    expect(vault.decrypt(secret, project.id)).toBe(TOKEN);
  });

  it('ends ready when the bootstrap succeeds', async () => {
    const { ready } = await service.create(body);
    expect((await ready).status).toBe('ready');
    const list = await buildApp({ auth: openAccess, projects: service }).inject({
      method: 'GET',
      url: '/api/projects',
    });
    expect(list.json()).toMatchObject([{ slug: 'mi-tienda', status: 'ready', statusDetail: null }]);
  });

  it('ends in error with a redacted detail when the bootstrap fails', async () => {
    bootstrapResult = async () => {
      throw new Error(`git clone failed for ${TOKEN}`);
    };
    const { ready } = await service.create(body);
    const final = await ready;
    expect(final.status).toBe('error');
    expect(final.statusDetail).toContain('[redacted]');
    expect(final.statusDetail).not.toContain(TOKEN);
  });

  it.each<[string, unknown, string]>([
    ['missing name', { ...body, name: '' }, 'name'],
    ['ssh url', { ...body, repoUrl: 'git@github.com:acme/tienda.git' }, 'repoUrl'],
    ['url with credentials', { ...body, repoUrl: 'https://x:y@github.com/acme/tienda' }, 'repoUrl'],
    ['short token', { ...body, token: 'abc' }, 'token'],
    ['bad workflow mode', { ...body, workflowMode: 'yolo' }, 'workflowMode'],
  ])('rejects %s with 400', async (_name, payload, field) => {
    const res = await post(payload);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'invalid_input', field });
    expect(bootstrapCalls).toHaveLength(0);
  });

  it('rejects a name without letters or digits', async () => {
    const res = await post({ ...body, name: '¡¿!?' });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'invalid_name', field: 'name' });
  });

  it.each<[GitHubError['code'], number, string | undefined]>([
    ['invalid_token', 422, 'token'],
    ['repo_not_found', 422, 'repoUrl'],
    ['no_push_permission', 422, 'token'],
    ['github_unavailable', 502, undefined],
  ])(
    'maps GitHub %s to %i with a Spanish message and stores nothing',
    async (code, status, field) => {
      github = {
        verifyPushAccess: async () => {
          throw new GitHubError(code, 'x');
        },
      };
      const res = await post(body);
      expect(res.statusCode).toBe(status);
      expect(res.json()).toMatchObject({ error: code });
      expect((res.json() as { field?: string }).field).toBe(field);
      expect((res.json() as { message: string }).message).toMatch(/[áéíóúñ]|GitHub|token|repo/);
      expect(db.prepare('SELECT COUNT(*) AS n FROM projects').get()).toEqual({ n: 0 });
      expect(db.prepare('SELECT COUNT(*) AS n FROM credentials').get()).toEqual({ n: 0 });
    },
  );

  it('rejects a duplicated name with 409', async () => {
    expect((await post(body)).statusCode).toBe(202);
    const res = await post({ ...body, name: 'mi tienda' });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'slug_taken', field: 'name' });
  });

  it('rejects when a leftover folder exists with 409', async () => {
    mkdirSync(join(root, 'mi-tienda'));
    const res = await post(body);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'folder_exists' });
  });

  it('answers a generic 500 without internal details', async () => {
    github = {
      verifyPushAccess: async () => {
        throw new Error(`boom /workspace/secret ${TOKEN}`);
      },
    };
    const res = await post(body);
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: 'internal_error', message: 'Error interno del servidor' });
  });
});

describe('DELETE /api/projects/:id', () => {
  const del = (id: string) =>
    buildApp({ auth: openAccess, projects: service }).inject({
      method: 'DELETE',
      url: `/api/projects/${id}`,
    });

  it('deletes a failed project, its token and its partial clone, and frees the name', async () => {
    bootstrapResult = async () => {
      mkdirSync(join(root, 'mi-tienda', '.git'), { recursive: true });
      throw new Error('clone failed');
    };
    const { project, ready } = await service.create(body);
    expect((await ready).status).toBe('error');
    // A symlink in the partial clone is removed, never followed.
    const outside = mkdtempSync(join(tmpdir(), 'devpod-outside-'));
    writeFileSync(join(outside, 'keep.txt'), 'x');
    symlinkSync(outside, join(root, 'mi-tienda', 'link'));

    const res = await del(project.id);
    expect(res.statusCode).toBe(204);
    expect(existsSync(join(root, 'mi-tienda'))).toBe(false);
    expect(existsSync(join(outside, 'keep.txt'))).toBe(true);
    expect(service.get(project.id)).toBeUndefined();
    expect(db.prepare('SELECT COUNT(*) AS n FROM credentials').get()).toEqual({ n: 0 });
    rmSync(outside, { recursive: true, force: true });

    bootstrapResult = async () => undefined;
    expect((await post(body)).statusCode).toBe(202);
  });

  it('refuses projects that are ready or still being created, and unknown ids', async () => {
    let release: () => void = () => undefined;
    bootstrapResult = () =>
      new Promise<void>((resolve) => {
        release = resolve;
      });
    const { project, ready } = await service.create(body);
    expect((await del(project.id)).json()).toMatchObject({ error: 'project_not_failed' });
    release();
    await ready;
    const res = await del(project.id);
    expect(res.statusCode).toBe(409);
    expect(existsSync(join(root, 'mi-tienda'))).toBe(false); // the fake bootstrap made none
    expect(service.get(project.id)?.status).toBe('ready');
    expect((await del('nope')).statusCode).toBe(404);
  });
});
