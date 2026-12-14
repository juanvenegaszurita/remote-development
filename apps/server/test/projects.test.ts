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
      return {
        initializedEmptyRepo: false,
        graphifyCommit: true,
        specKitCommit: false,
        headCommit: 'a'.repeat(40),
      };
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

  it('refuses a project still being created, and unknown ids', async () => {
    let release: () => void = () => undefined;
    bootstrapResult = () =>
      new Promise<void>((resolve) => {
        release = resolve;
      });
    const { project, ready } = await service.create(body);
    const creating = await del(project.id);
    expect(creating.statusCode).toBe(409);
    expect(creating.json()).toMatchObject({ error: 'project_creating' });
    release();
    await ready;
    expect((await del('nope')).statusCode).toBe(404);
  });

  it('archives a ready project: off the list, token gone, folder kept, name still taken', async () => {
    const archived: string[] = [];
    const busy = new Set<string>();
    const archiving = createProjectService({
      db,
      vault,
      paths: createProjectPaths(root),
      github: { verifyPushAccess: (repo, token) => github.verifyPushAccess(repo, token) },
      bootstrap: async (input) => {
        mkdirSync(join(input.dir, '.git'), { recursive: true });
        writeFileSync(join(input.dir, 'a.txt'), 'sin publicar');
        return {
          initializedEmptyRepo: false,
          graphifyCommit: true,
          specKitCommit: false,
          headCommit: 'a'.repeat(40),
        };
      },
      author: { name: 'a', email: 'a@a' },
      queue: { isBusy: (id) => busy.has(id), waiting: () => [] },
      onArchived: (id) => archived.push(id),
    });
    const app = buildApp({ auth: openAccess, projects: archiving });
    const { project, ready } = await archiving.create(body);
    await ready;

    busy.add(project.id);
    const refused = await app.inject({ method: 'DELETE', url: `/api/projects/${project.id}` });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: 'project_busy' });
    expect(archived).toEqual([]);
    busy.clear();

    const res = await app.inject({ method: 'DELETE', url: `/api/projects/${project.id}` });
    expect(res.statusCode).toBe(204);
    expect(archived).toEqual([project.id]);
    expect(archiving.list()).toEqual([]);
    expect(archiving.get(project.id)?.status).toBe('archived');
    expect(db.prepare('SELECT COUNT(*) AS n FROM credentials').get()).toEqual({ n: 0 });
    expect(
      db
        .prepare('SELECT archived_at IS NOT NULL AS done FROM projects WHERE id = ?')
        .get(project.id),
    ).toEqual({ done: 1 });
    expect(existsSync(join(root, 'mi-tienda', 'a.txt'))).toBe(true);
    // The token is not in the database in any form.
    const dump = JSON.stringify(db.prepare('SELECT * FROM projects').all());
    expect(dump).not.toContain(TOKEN);

    const again = await app.inject({ method: 'DELETE', url: `/api/projects/${project.id}` });
    expect(again.statusCode).toBe(404);
    const retry = await app.inject({ method: 'POST', url: '/api/projects', payload: body });
    expect(retry.statusCode).toBe(409);
    expect(retry.json()).toMatchObject({ error: 'slug_archived', field: 'name' });
    await app.close();
  });
});

describe('PATCH /api/projects/:id', () => {
  const patch = (payload: unknown, id = 'p1') =>
    buildApp({ auth: openAccess, projects: service }).inject({
      method: 'PATCH',
      url: `/api/projects/${id}`,
      payload: payload as object,
    });

  beforeEach(() => {
    db.prepare(
      `INSERT INTO projects (id, slug, name, repo_url, status) VALUES
       ('p1', 'tienda', 'Tienda', 'https://github.com/acme/tienda.git', 'ready')`,
    ).run();
    const secret = vault.encrypt(TOKEN, 'p1');
    db.prepare(
      'INSERT INTO credentials (id, project_id, ciphertext, iv, auth_tag, key_version) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('c1', 'p1', secret.ciphertext, secret.iv, secret.authTag, secret.keyVersion);
  });

  it('changes the mode, the preview branch and the Coolify app', async () => {
    const res = await patch({
      workflowMode: 'spec',
      previewBranch: 'staging',
      coolifyAppUuid: 'abc',
    });
    expect(res.statusCode).toBe(200);
    expect(projectDtoSchema.parse(res.json())).toMatchObject({
      workflowMode: 'spec',
      previewBranch: 'staging',
      coolifyAppUuid: 'abc',
    });
    const unlinked = await patch({ coolifyAppUuid: null });
    expect(unlinked.json()).toMatchObject({ coolifyAppUuid: null, workflowMode: 'spec' });
  });

  it('checks a new token against GitHub before replacing the stored one', async () => {
    const NEW = 'github_pat_11NEWTOKEN00000000000000000';
    const seen: string[] = [];
    github = {
      verifyPushAccess: async (repo, token) => {
        seen.push(`${repo.owner}/${repo.name}:${token}`);
        if (token !== NEW) throw new GitHubError('invalid_token', 'bad');
        return { defaultBranch: 'main', private: true };
      },
    };
    const bad = await patch({ token: 'github_pat_11WRONGTOKEN000000000000000' });
    expect(bad.statusCode).toBe(422);
    expect(bad.json()).toMatchObject({ error: 'invalid_token', field: 'token' });
    const stored = () =>
      db.prepare('SELECT ciphertext, iv, auth_tag, key_version FROM credentials').get() as {
        ciphertext: Buffer;
        iv: Buffer;
        auth_tag: Buffer;
        key_version: number;
      };
    const decrypt = () => {
      const row = stored();
      return vault.decrypt(
        {
          ciphertext: row.ciphertext,
          iv: row.iv,
          authTag: row.auth_tag,
          keyVersion: row.key_version,
        },
        'p1',
      );
    };
    expect(decrypt()).toBe(TOKEN);
    const ok = await patch({ token: NEW });
    expect(ok.statusCode).toBe(200);
    expect(JSON.stringify(ok.json())).not.toContain(NEW);
    expect(decrypt()).toBe(NEW);
    expect(seen.at(-1)).toBe(`acme/tienda:${NEW}`);
  });

  it('renames what the PWA shows; the slug and the folder stay', async () => {
    db.prepare(
      `INSERT INTO projects (id, slug, name, repo_url, status) VALUES
       ('p2', 'blog', 'Blog', 'https://github.com/acme/blog.git', 'ready')`,
    ).run();
    const res = await patch({ name: '  Tienda Online  ' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ name: 'Tienda Online', slug: 'tienda' });
    expect((await patch({ name: 'tienda online' })).statusCode).toBe(200);
    expect((await patch({ name: 'BLOG' })).json()).toMatchObject({
      error: 'name_taken',
      field: 'name',
    });
    expect((await patch({ name: '¡¡!!' })).json()).toMatchObject({
      error: 'invalid_name',
      field: 'name',
    });
    expect((await patch({ name: '' })).json()).toMatchObject({ field: 'name' });
    expect(service.get('p1')?.name).toBe('tienda online');
  });

  it('waits for turns and publishes, also one that starts while GitHub checks the token', async () => {
    const busy = new Set<string>();
    const updates: string[] = [];
    let duringCheck = (): void => undefined;
    const editing = createProjectService({
      db,
      vault,
      paths: createProjectPaths(root),
      github: {
        verifyPushAccess: async () => {
          duringCheck();
          return { defaultBranch: 'main', private: true };
        },
      },
      bootstrap: () => Promise.reject(new Error('not used')),
      author: { name: 'a', email: 'a@a' },
      queue: { isBusy: (id) => busy.has(id), waiting: () => [] },
      onUpdated: (before, after) => updates.push(`${before.previewBranch}->${after.previewBranch}`),
    });
    const app = buildApp({ auth: openAccess, projects: editing });
    const send = (payload: object) =>
      app.inject({ method: 'PATCH', url: '/api/projects/p1', payload });

    busy.add('p1');
    const refused = await send({ previewBranch: 'staging' });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: 'project_busy' });
    busy.clear();

    duringCheck = () => busy.add('p1');
    const raced = await send({
      previewBranch: 'staging',
      token: 'github_pat_11RACETOKEN0000000000000',
    });
    expect(raced.json()).toMatchObject({ error: 'project_busy' });
    expect(editing.get('p1')?.previewBranch).toBe('preview');
    busy.clear();
    duringCheck = () => undefined;

    expect((await send({ previewBranch: 'staging' })).statusCode).toBe(200);
    expect(updates).toEqual(['preview->staging']);
    await app.close();
  });

  it('refuses empty or invalid changes and projects that are not ready', async () => {
    expect((await patch({})).statusCode).toBe(400);
    expect((await patch({ workflowMode: 'otro' })).statusCode).toBe(400);
    expect((await patch({ previewBranch: 'a b' })).json()).toMatchObject({
      field: 'previewBranch',
    });
    expect((await patch({ workflowMode: 'spec' }, 'nope')).statusCode).toBe(404);
    db.prepare("UPDATE projects SET status = 'archived' WHERE id = 'p1'").run();
    expect((await patch({ workflowMode: 'spec' })).statusCode).toBe(404);
  });
});
