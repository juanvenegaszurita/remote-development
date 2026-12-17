import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { MAIN_REPO_ID, type CurrentUser, type GithubTokenDto } from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { Auth } from '../src/auth/index.js';
import { openAccess } from './helpers/auth.js';
import { createUserStore } from '../src/auth/users.js';
import { createGitHubClient, GitHubError } from '../src/credentials/github.js';
import { createGithubTokens, type GithubTokens } from '../src/credentials/tokens.js';
import { Vault } from '../src/credentials/vault.js';
import type { Database } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import { createProjectPaths } from '../src/projects/paths.js';
import { createRepoService, type RepoService } from '../src/projects/repoService.js';
import { createRepoStore } from '../src/projects/repos.js';
import { createProjectService, type ProjectService } from '../src/projects/service.js';

const OLD = 'github_pat_11OLDVALUE00000000000000';
const NEW = 'github_pat_11NEWVALUE00000000000000';
const PASTED = 'github_pat_11PASTED0000000000000000';

let db: Database;
let root: string;
let vault: Vault;
let tokens: GithubTokens;
let projects: ProjectService;
let repos: RepoService;
let app: FastifyInstance;
let ana: CurrentUser;
let beto: CurrentUser;
let user: CurrentUser;
/** Repos (owner/name) the new token cannot push to. */
let denied: Set<string>;
let down: boolean;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'devpod-tokens-'));
  db = new BetterSqlite3(':memory:');
  db.pragma('foreign_keys = ON');
  migrate(db);
  vault = new Vault(randomBytes(32));
  denied = new Set();
  down = false;
  const users = createUserStore(db, []);
  ana = users.get(users.add('ana@example.com', 'member').id) as CurrentUser;
  beto = users.get(users.add('beto@example.com', 'member').id) as CurrentUser;
  user = ana;
  const github = {
    verifyPushAccess: async (repo: { owner: string; name: string }, token: string) => {
      if (down) throw new GitHubError('github_unavailable', 'down');
      if (token === NEW && denied.has(`${repo.owner}/${repo.name}`)) {
        throw new GitHubError('no_push_permission', 'no');
      }
      return { defaultBranch: 'main', private: true };
    },
    account: async (token: string) => {
      if (token.includes('BAD')) throw new GitHubError('invalid_token', 'no');
      return { login: 'ana-gh', expiresAt: '2027-01-01T00:00:00.000Z' };
    },
    listRepos: async (token: string) => ({
      repos: [
        {
          fullName: `acme/${token === OLD ? 'old' : 'new'}`,
          url: 'https://github.com/acme/x',
          private: true,
          description: null,
        },
      ],
      truncated: false,
    }),
  };
  tokens = createGithubTokens({ db, vault, github });
  const paths = createProjectPaths(root);
  const author = { name: 'a', email: 'a@a' };
  repos = createRepoService({
    db,
    vault,
    paths,
    author,
    github,
    tokens,
    clone: async () => ({ headCommit: 'b'.repeat(40) }),
    graphify: async () => undefined as never,
  });
  projects = createProjectService({
    db,
    vault,
    paths,
    github,
    tokens,
    author,
    workspace: repos.workspace,
    bootstrap: async (input) => {
      mkdirSync(join(input.dir, '.git', 'info'), { recursive: true });
      return {
        initializedEmptyRepo: false,
        graphifyCommit: true,
        specKitCommit: false,
        headCommit: 'a'.repeat(40),
      };
    },
  });
  const auth: Auth = { ...openAccess, users, authenticate: () => Promise.resolve(user) };
  app = buildApp({ auth, projects, repos, githubTokens: tokens });
});
afterEach(async () => {
  await app.close();
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
  app.inject({ method, url, ...(payload ? { payload } : {}) });
const save = async (token = OLD, name?: string) =>
  (
    await call('POST', '/api/github/tokens', { token, ...(name ? { name } : {}) })
  ).json() as GithubTokenDto;
const tokenOf = (projectId: string, repoId = MAIN_REPO_ID) =>
  createRepoStore(db, vault).token(projectId, repoId);

describe('saved GitHub tokens', () => {
  it('saves one encrypted, names it after its user and never returns it', async () => {
    const res = await call('POST', '/api/github/tokens', { token: OLD });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      name: 'ana-gh',
      login: 'ana-gh',
      expiresAt: '2027-01-01T00:00:00.000Z',
      projects: [],
    });
    expect((await save(PASTED)).name).toBe('ana-gh 2');
    const list = await call('GET', '/api/github/tokens');
    expect(list.json()).toHaveLength(2);
    expect(list.body + res.body).not.toContain('github_pat');
    expect(JSON.stringify(db.prepare('SELECT * FROM github_tokens').all())).not.toContain(
      'github_pat',
    );
    expect(tokens.secret(ana.id, res.json<GithubTokenDto>().id)).toBe(OLD);
  });

  it('refuses a bad token, a taken name and a short value', async () => {
    const bad = await call('POST', '/api/github/tokens', { token: 'github_pat_BAD_00000000000' });
    expect([bad.statusCode, bad.json<{ field: string }>().field]).toEqual([422, 'token']);
    await save(OLD, 'Trabajo');
    const taken = await call('POST', '/api/github/tokens', { token: NEW, name: 'trabajo' });
    expect([taken.statusCode, taken.json<{ field: string }>().field]).toEqual([409, 'name']);
    expect((await call('POST', '/api/github/tokens', { token: 'x' })).statusCode).toBe(400);
  });

  it('lists the repos of the token', async () => {
    const { id } = await save();
    const res = await call('GET', `/api/github/tokens/${id}/repos`);
    expect(res.json()).toMatchObject({ repos: [{ fullName: 'acme/old' }], truncated: false });
  });

  it("nobody reaches another person's", async () => {
    const { id } = await save();
    user = beto;
    expect((await call('GET', '/api/github/tokens')).json()).toEqual([]);
    expect((await call('GET', `/api/github/tokens/${id}/repos`)).statusCode).toBe(404);
    expect((await call('PATCH', `/api/github/tokens/${id}`, { token: NEW })).statusCode).toBe(404);
    expect((await call('DELETE', `/api/github/tokens/${id}`)).statusCode).toBe(404);
    const created = await call('POST', '/api/projects', {
      name: 'Robo',
      repoUrl: 'https://github.com/acme/x',
      tokenId: id,
    });
    expect([created.statusCode, created.json<{ field: string }>().field]).toEqual([422, 'token']);
    expect(projects.list()).toEqual([]);
  });
});

describe('repos added with a saved token', () => {
  /** A project: principal with the saved token, web reusing it, docs with a pasted one. */
  async function workspace() {
    const { id } = await save();
    const { project, ready } = await projects.create(
      {
        name: 'Tienda',
        repoUrl: 'https://github.com/acme/api',
        tokenId: id,
        repos: [
          { repoUrl: 'https://github.com/acme/web' },
          { repoUrl: 'https://github.com/acme/docs', token: PASTED },
        ],
      },
      ana.id,
    );
    await ready;
    const [, web, docs] = (projects.get(project.id)?.repos ?? []).map((repo) => repo.id);
    return { id, projectId: project.id, web: web ?? '', docs: docs ?? '' };
  }

  it('needs a token or a saved one', async () => {
    const res = await call('POST', '/api/projects', {
      name: 'X',
      repoUrl: 'https://github.com/acme/api',
    });
    expect([res.statusCode, res.json<{ field: string }>().field]).toEqual([400, 'token']);
  });

  it('copies it to each repo, also to one added later', async () => {
    const { id, projectId, web, docs } = await workspace();
    expect([tokenOf(projectId), tokenOf(projectId, web), tokenOf(projectId, docs)]).toEqual([
      OLD,
      OLD,
      PASTED,
    ]);
    expect(tokens.list(ana.id)[0]?.projects).toEqual(['Tienda']);
    const added = await call('POST', `/api/projects/${projectId}/repos`, {
      repoUrl: 'https://github.com/acme/app',
      tokenId: id,
    });
    expect(added.statusCode).toBe(202);
    expect(tokenOf(projectId, added.json<{ id: string }>().id)).toBe(OLD);
  });

  it('a renewed token reaches the repos that use it and can be pushed to', async () => {
    const { id, projectId, web, docs } = await workspace();
    denied.add('acme/web');
    const res = await call('PATCH', `/api/github/tokens/${id}`, { token: NEW });
    expect(res.json()).toMatchObject({
      failed: [{ project: 'Tienda', repoUrl: 'https://github.com/acme/web.git' }],
    });
    expect([tokenOf(projectId), tokenOf(projectId, web), tokenOf(projectId, docs)]).toEqual([
      NEW,
      OLD,
      PASTED,
    ]);
  });

  it('changes nothing when GitHub does not answer', async () => {
    const { id, projectId } = await workspace();
    down = true;
    expect((await call('PATCH', `/api/github/tokens/${id}`, { token: NEW })).statusCode).toBe(502);
    expect(tokens.secret(ana.id, id)).toBe(OLD);
    expect(tokenOf(projectId)).toBe(OLD);
  });

  it('a project that changes to a pasted token stops following the saved one', async () => {
    const { id, projectId, web } = await workspace();
    const patch = await call('PATCH', `/api/projects/${projectId}`, { token: PASTED });
    expect(patch.statusCode).toBe(200);
    await call('PATCH', `/api/github/tokens/${id}`, { token: NEW });
    expect([tokenOf(projectId), tokenOf(projectId, web)]).toEqual([PASTED, NEW]);
    // And back to the saved one.
    await call('PATCH', `/api/projects/${projectId}`, { tokenId: id });
    expect(tokenOf(projectId)).toBe(NEW);
  });

  it('keeps the projects working when the saved token is removed', async () => {
    const { id, projectId, web } = await workspace();
    expect((await call('DELETE', `/api/github/tokens/${id}`)).statusCode).toBe(204);
    expect([tokenOf(projectId), tokenOf(projectId, web)]).toEqual([OLD, OLD]);
    expect(tokens.list(ana.id)).toEqual([]);
  });
});

describe('GitHub account calls', () => {
  const repo = (n: number, extra: object = {}) => ({
    full_name: `acme/r${n}`,
    private: true,
    description: 'x',
    permissions: { push: true },
    ...extra,
  });

  it('reads the user and the expiry of the token', async () => {
    const client = createGitHubClient(
      (async () =>
        new Response('{"login":"ana"}', {
          headers: { 'github-authentication-token-expiration': '2027-03-01 10:00:00 UTC' },
        })) as typeof fetch,
    );
    expect(await client.account(OLD)).toEqual({
      login: 'ana',
      expiresAt: '2027-03-01T10:00:00.000Z',
    });
  });

  it('follows the pages and leaves out archived and read-only repos', async () => {
    const urls: string[] = [];
    const client = createGitHubClient((async (url: string) => {
      urls.push(url);
      const page = url.endsWith('page=1')
        ? Array.from({ length: 100 }, (_, i) => repo(i))
        : [repo(100), repo(101, { archived: true }), repo(102, { permissions: { push: false } })];
      return new Response(JSON.stringify(page));
    }) as typeof fetch);
    const list = await client.listRepos(OLD);
    expect(list.repos).toHaveLength(101);
    expect(list.truncated).toBe(false);
    expect(list.repos[100]).toEqual({
      fullName: 'acme/r100',
      url: 'https://github.com/acme/r100',
      private: true,
      description: 'x',
    });
    expect(urls).toHaveLength(2);
  });

  it('says when the token is rejected', async () => {
    const client = createGitHubClient(
      (async () => new Response('{}', { status: 401 })) as typeof fetch,
    );
    await expect(client.listRepos(OLD)).rejects.toMatchObject({ code: 'invalid_token' });
  });
});
