import BetterSqlite3, { type Database } from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { migrate } from '../src/db/migrate.js';
import {
  CoolifyApiError,
  createCoolifyAdmin,
  type CoolifyAdmin,
} from '../src/deploy/coolifyAdmin.js';
import { createRollback, type Rollback } from '../src/deploy/rollback.js';
import { createPublishDeployer } from '../src/deploy/trigger.js';
import { openAccess } from './helpers/auth.js';

const OLD = 'a'.repeat(40);
const MID = 'b'.repeat(40);
const NEW = 'c'.repeat(40);

let db: Database;
let events: string[];
let apps: Record<string, string | undefined>;
let hasAdmin: boolean;
let failPin: boolean;
let failDeploy: boolean;
let rollback: Rollback;
let app: FastifyInstance;

const admin = {
  pinCommit: async (uuid: string, commit: string) => {
    events.push(`pin ${uuid} ${commit}`);
    if (failPin) throw new CoolifyApiError(422, 'git_commit_sha no válido');
  },
  deploy: async (uuid: string) => {
    events.push(`deploy ${uuid}`);
    if (failDeploy) throw new CoolifyApiError(500, 'boom');
  },
} as unknown as CoolifyAdmin;

const publish = (id: string, commit: string | null, status: string, at: string, repo?: string) =>
  db
    .prepare(
      `INSERT INTO publishes (id, project_id, repo_id, branch, commit_sha, message, status, created_at)
       VALUES (?, 'p1', ?, 'preview', ?, ?, ?, ?)`,
    )
    .run(id, repo ?? null, commit, `mensaje ${id}`, status, at);
const pins = () => db.prepare('SELECT repo_id, commit_sha FROM deploy_pins ORDER BY repo_id').all();

beforeEach(() => {
  db = new BetterSqlite3(':memory:');
  db.pragma('foreign_keys = ON');
  migrate(db);
  db.prepare(
    `INSERT INTO projects (id, slug, name, repo_url, status) VALUES ('p1', 'tienda', 'Tienda', 'https://github.com/a/b', 'ready')`,
  ).run();
  db.prepare(
    `INSERT INTO projects (id, slug, name, repo_url, status) VALUES ('p2', 'otra', 'Otra', 'https://github.com/a/c', 'ready')`,
  ).run();
  db.prepare(
    `INSERT INTO project_repos (id, project_id, slug, repo_url, status) VALUES ('r1', 'p1', 'api', 'https://github.com/a/api', 'ready')`,
  ).run();
  publish('old', OLD, 'pushed', '2026-01-01T10:00:00.000Z');
  publish('mid', MID, 'pushed', '2026-01-02T10:00:00.000Z');
  publish('bad', null, 'failed', '2026-01-03T10:00:00.000Z');
  publish('new', NEW, 'pushed', '2026-01-04T10:00:00.000Z');
  publish('api-old', OLD, 'pushed', '2026-01-01T11:00:00.000Z', 'r1');
  publish('api-new', NEW, 'pushed', '2026-01-05T11:00:00.000Z', 'r1');
  events = [];
  apps = { main: 'app-main', r1: 'app-api' };
  hasAdmin = true;
  failPin = false;
  failDeploy = false;
  rollback = createRollback({
    db,
    store: { get: (_project: string, repo: string) => ({ coolifyAppUuid: apps[repo] }) as never },
    admin: () => (hasAdmin ? admin : null),
    watch: (project, commit, repo) => events.push(`watch ${project} ${commit.slice(0, 1)} ${repo}`),
  });
  app = buildApp({ auth: openAccess, projects: {} as never, rollback });
});
afterEach(async () => {
  await app.close();
  db.close();
});

const go = (publishId: string, project = 'p1') =>
  app.inject({ method: 'POST', url: `/api/projects/${project}/publishes/${publishId}/rollback` });

describe('rollback: deploying an earlier published commit (F30)', () => {
  it('pins the commit in Coolify, deploys it, remembers the pin and follows the deploy', async () => {
    const response = await go('old');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ repo: 'main', commit: OLD, mode: 'rollback' });
    // In this order: Coolify is told which commit before it is told to build.
    expect(events).toEqual([`pin app-main ${OLD}`, 'deploy app-main', 'watch p1 a main']);
    expect(pins()).toEqual([{ repo_id: 'main', commit_sha: OLD }]);
    expect(rollback.isPinned('p1', 'main')).toBe(true);
  });

  it('choosing another old version moves the pin', async () => {
    await go('old');
    await go('mid');
    expect(pins()).toEqual([{ repo_id: 'main', commit_sha: MID }]);
  });

  it('choosing the newest one puts the app back on its branch', async () => {
    await go('old');
    events.length = 0;
    const response = await go('new');
    expect(response.json()).toEqual({ repo: 'main', commit: NEW, mode: 'latest' });
    expect(events).toEqual(['pin app-main HEAD', 'deploy app-main', 'watch p1 c main']);
    expect(pins()).toEqual([]);
  });

  it('the newest of a repo that is not pinned is just a normal deploy of its branch', async () => {
    const response = await go('new');
    expect(response.json().mode).toBe('latest');
    expect(events[0]).toBe('pin app-main HEAD');
    expect(pins()).toEqual([]);
  });

  it('each repo of a workspace has its own app and its own pin', async () => {
    const response = await go('api-old');
    expect(response.json()).toEqual({ repo: 'r1', commit: OLD, mode: 'rollback' });
    expect(events[0]).toBe(`pin app-api ${OLD}`);
    expect(pins()).toEqual([{ repo_id: 'r1', commit_sha: OLD }]);
    expect(rollback.isPinned('p1', 'main')).toBe(false);
    // The newest of the principal is not the newest of this repo.
    expect((await go('api-new')).json().mode).toBe('latest');
    expect(pins()).toEqual([]);
  });

  it('only a publish of this project that pushed fine can be deployed', async () => {
    const cases: Array<[string, string, number, string]> = [
      ['nope', 'p1', 404, 'publish_not_found'],
      // Another project's publish is not found through this one.
      ['old', 'p2', 404, 'publish_not_found'],
      ['bad', 'p1', 409, 'not_deployable'],
    ];
    for (const [id, project, status, code] of cases) {
      const response = await go(id, project);
      expect(response.statusCode, id).toBe(status);
      expect(response.json().error, id).toBe(code);
    }
    expect(events).toEqual([]);
    expect(pins()).toEqual([]);
  });

  it('never sends Coolify a commit that is not a hash', async () => {
    db.prepare("UPDATE publishes SET commit_sha = '; rm -rf /' WHERE id = 'old'").run();
    const response = await go('old');
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe('invalid_commit');
    expect(events).toEqual([]);
  });

  it('needs the repo to have an app and the Coolify connection that can write', async () => {
    apps['main'] = undefined;
    const noApp = await go('old');
    expect([noApp.statusCode, noApp.json().error]).toEqual([409, 'no_app']);
    apps['main'] = 'app-main';
    hasAdmin = false;
    const noConnection = await go('old');
    expect([noConnection.statusCode, noConnection.json().error]).toEqual([409, 'no_connection']);
    expect(noConnection.json().message).toMatch(/conecta Coolify/);
    expect(events).toEqual([]);
    expect(pins()).toEqual([]);
  });

  it('if Coolify refuses the commit, nothing is pinned or deployed', async () => {
    failPin = true;
    const response = await go('old');
    expect(response.statusCode).toBe(502);
    expect(response.json()).toEqual({
      error: 'coolify_error',
      message: expect.stringContaining('git_commit_sha'),
    });
    expect(events).toEqual([`pin app-main ${OLD}`]);
    expect(pins()).toEqual([]);
  });

  it('if the deploy fails after the pin, the pin is kept: Coolify is pinned', async () => {
    failDeploy = true;
    expect((await go('old')).statusCode).toBe(502);
    expect(pins()).toEqual([{ repo_id: 'main', commit_sha: OLD }]);
    expect(events).not.toContain('watch p1 a main');
  });
});

describe('a Publish puts a pinned app back (F30)', () => {
  function setup(trigger: 'api' | 'webhook', withAdmin = true) {
    const errors: unknown[] = [];
    const run = createPublishDeployer({
      store: {
        get: () => ({ coolifyAppUuid: 'app-main' }) as never,
        deployTrigger: () => trigger,
      },
      admin: () => (withAdmin ? admin : null),
      watch: (p, c, r) => events.push(`watch ${p} ${c} ${r}`),
      pins: rollback,
      onError: (error) => errors.push(error),
    });
    return { run, errors };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('unpins, clears the pin and builds the new push, even for an app that deploys by webhook', async () => {
    await go('old');
    events.length = 0;
    const { run } = setup('webhook');
    run('p1', 'new', 'main');
    await settle();
    expect(events).toEqual(['pin app-main HEAD', 'deploy app-main', 'watch p1 new main']);
    expect(pins()).toEqual([]);
  });

  it('an app that is not pinned deploys as before', async () => {
    const webhook = setup('webhook');
    webhook.run('p1', 'new', 'main');
    await settle();
    expect(events).toEqual(['watch p1 new main']);
    events.length = 0;
    const api = setup('api');
    api.run('p1', 'new', 'main');
    await settle();
    expect(events).toEqual(['deploy app-main', 'watch p1 new main']);
  });

  it('if it cannot unpin, it says so, keeps the pin and does not follow a deploy', async () => {
    await go('old');
    events.length = 0;
    failPin = true;
    const { run, errors } = setup('webhook');
    run('p1', 'new', 'main');
    await settle();
    expect(errors).toHaveLength(1);
    expect(events).toEqual(['pin app-main HEAD']);
    expect(pins()).toEqual([{ repo_id: 'main', commit_sha: OLD }]);
  });
});

describe('the Coolify client pins a commit (F30)', () => {
  it('PATCHes git_commit_sha and refuses anything that is not a hash or HEAD', async () => {
    const calls: Array<{ method: string; path: string; body: unknown }> = [];
    const client = createCoolifyAdmin({
      baseUrl: 'https://coolify.test',
      token: 'tok',
      fetch: vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({
          method: init?.method ?? 'GET',
          path: new URL(String(url)).pathname.replace('/api/v1', ''),
          body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        });
        return new Response('{"message":"ok"}', { status: 200 });
      }) as unknown as typeof fetch,
    });
    await client.pinCommit('app-1', OLD);
    await client.pinCommit('app-1', 'HEAD');
    expect(calls).toEqual([
      { method: 'PATCH', path: '/applications/app-1', body: { git_commit_sha: OLD } },
      { method: 'PATCH', path: '/applications/app-1', body: { git_commit_sha: 'HEAD' } },
    ]);
    for (const bad of ['', 'main', 'abc', `${OLD}; x`, '../x']) {
      await expect(client.pinCommit('app-1', bad), bad).rejects.toBeInstanceOf(CoolifyApiError);
    }
    expect(calls).toHaveLength(2);
  });
});
