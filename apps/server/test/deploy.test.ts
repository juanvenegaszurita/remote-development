import BetterSqlite3 from 'better-sqlite3';
import { deployStatusSchema, serverMessageSchema, type DeployStatus } from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type { Database } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import {
  coolifyApiRoot,
  CoolifyError,
  createCoolifyClient,
  firstHttpUrl,
  type CoolifyClient,
  type CoolifyDeployment,
} from '../src/deploy/coolify.js';
import { createDeployService, deployStateOf, type DeployService } from '../src/deploy/status.js';
import type { ProjectService } from '../src/projects/service.js';
import { openAccess } from './helpers/auth.js';

const TOKEN = '3|coolify-secret-token';
const COMMIT = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';

describe('Coolify client', () => {
  interface Call {
    url: string;
    init: RequestInit | undefined;
  }
  function fakeFetch(answer: (url: string) => Response | Promise<Response>) {
    const calls: Call[] = [];
    const fetch = vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      calls.push({ url, init });
      return Promise.resolve(answer(url));
    });
    return { calls, fetch: fetch as unknown as typeof globalThis.fetch };
  }
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  it('normalizes the configured address to /api/v1', () => {
    expect(coolifyApiRoot('https://coolify.example.com')).toBe(
      'https://coolify.example.com/api/v1',
    );
    expect(coolifyApiRoot('https://coolify.example.com/api/v1/')).toBe(
      'https://coolify.example.com/api/v1',
    );
    expect(coolifyApiRoot('http://10.0.0.2:8000/?x=1#y')).toBe('http://10.0.0.2:8000/api/v1');
    expect(() => coolifyApiRoot('file:///etc/passwd')).toThrow();
  });

  it('keeps only plain http(s) URLs from fqdn', () => {
    expect(firstHttpUrl('https://a.example.com,https://b.example.com')).toBe(
      'https://a.example.com/',
    );
    expect(firstHttpUrl(' javascript:alert(1) , http://ok.example.com')).toBe(
      'http://ok.example.com/',
    );
    expect(firstHttpUrl('https://user:pw@x.example.com')).toBeNull();
    expect(firstHttpUrl('data:text/html,hi')).toBeNull();
    expect(firstHttpUrl('')).toBeNull();
    expect(firstHttpUrl(null)).toBeNull();
  });

  it('asks for the newest deployment with the token only in the header, no redirects', async () => {
    const { calls, fetch } = fakeFetch((url) =>
      url.includes('/deployments/')
        ? json({
            count: 3,
            deployments: [
              {
                deployment_uuid: 'd3',
                status: 'in_progress',
                commit: COMMIT,
                created_at: '2026-12-13T10:00:00.000000Z',
                updated_at: '2026-12-13T10:01:00.000000Z',
                logs: 'secret build log',
              },
            ],
          })
        : json({ uuid: 'app1', fqdn: 'https://tienda.example.com' }),
    );
    const client = createCoolifyClient({ baseUrl: 'https://c.example.com', token: TOKEN, fetch });
    await expect(client.latestDeployment('app1')).resolves.toEqual({
      status: 'in_progress',
      commit: COMMIT,
      createdAt: '2026-12-13T10:00:00.000000Z',
      updatedAt: '2026-12-13T10:01:00.000000Z',
    });
    await expect(client.appUrl('app1')).resolves.toBe('https://tienda.example.com/');
    expect(calls.map((c) => c.url)).toEqual([
      'https://c.example.com/api/v1/deployments/applications/app1?skip=0&take=1',
      'https://c.example.com/api/v1/applications/app1',
    ]);
    for (const call of calls) {
      expect(call.url).not.toContain('secret');
      expect(call.init?.redirect).toBe('error');
      expect(new Headers(call.init?.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
    }
  });

  it('returns null without deployments and rejects odd uuids before any request', async () => {
    const { calls, fetch } = fakeFetch(() => json({ count: 0, deployments: [] }));
    const client = createCoolifyClient({ baseUrl: 'https://c.example.com', token: TOKEN, fetch });
    await expect(client.latestDeployment('app1')).resolves.toBeNull();
    await expect(client.latestDeployment('../teams')).rejects.toMatchObject({ code: 'not_found' });
    expect(calls).toHaveLength(1);
  });

  it('maps HTTP failures to codes without the token in the message', async () => {
    const cases: [Response | Error, string][] = [
      [json({ message: 'Not found' }, 404), 'not_found'],
      [json({ message: 'Unauthenticated.' }, 401), 'unauthorized'],
      [json({ message: 'Invalid token.' }, 400), 'unauthorized'],
      [json({ message: 'boom' }, 500), 'unreachable'],
      [new Response('<html>', { status: 200 }), 'bad_response'],
      [json({ deployments: 'nope' }), 'bad_response'],
      [new Error(`connect failed ${TOKEN}`), 'unreachable'],
    ];
    for (const [answer, code] of cases) {
      const fetch = vi.fn(() =>
        answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer),
      ) as unknown as typeof globalThis.fetch;
      const client = createCoolifyClient({ baseUrl: 'https://c.example.com', token: TOKEN, fetch });
      const error = await client.latestDeployment('app1').catch((e: unknown) => e);
      expect(error).toBeInstanceOf(CoolifyError);
      expect((error as CoolifyError).code).toBe(code);
      expect((error as CoolifyError).message).not.toContain(TOKEN);
    }
  });
});

describe('deployStateOf', () => {
  it('maps every Coolify deployment status', () => {
    expect(deployStateOf('queued')).toBe('building');
    expect(deployStateOf('in_progress')).toBe('building');
    expect(deployStateOf('finished')).toBe('running');
    expect(deployStateOf('skipped')).toBe('running');
    expect(deployStateOf('failed')).toBe('failed');
    expect(deployStateOf('cancelled-by-user')).toBe('failed');
    expect(deployStateOf('something-new')).toBe('unknown');
  });
});

describe('deploy service', () => {
  let db: Database;
  let latest: CoolifyDeployment | null;
  let failure: CoolifyError | null;
  let calls: number;
  let events: DeployStatus[];
  let service: DeployService;

  const coolify: CoolifyClient = {
    latestDeployment: () => {
      calls += 1;
      return failure ? Promise.reject(failure) : Promise.resolve(latest);
    },
    appUrl: () => Promise.resolve('https://tienda.example.com/'),
  };
  const deployment = (
    status: string,
    commit: string | null = COMMIT,
    createdAt: string | null = new Date().toISOString(),
  ): CoolifyDeployment => ({ status, commit, createdAt, updatedAt: createdAt });

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-13T12:00:00Z') });
    db = new BetterSqlite3(':memory:');
    db.pragma('foreign_keys = ON');
    migrate(db);
    db.prepare(
      `INSERT INTO projects (id, slug, name, repo_url, status, coolify_app_uuid)
       VALUES ('p1', 'tienda', 'Tienda', 'https://github.com/a/t.git', 'ready', 'app1'),
              ('p2', 'blog', 'Blog', 'https://github.com/a/b.git', 'ready', NULL)`,
    ).run();
    db.prepare(
      `INSERT INTO publishes (id, project_id, branch, commit_sha, message, status)
       VALUES ('u1', 'p1', 'preview', ?, 'feat: x', 'pushed')`,
    ).run(COMMIT);
    latest = deployment('finished', 'f'.repeat(40), '2026-12-12T10:00:00Z');
    failure = null;
    calls = 0;
    events = [];
    service = createDeployService({
      db,
      coolify,
      onStatus: (_projectId, status) => events.push(status),
      pollMs: 1000,
      pickupMs: 10_000,
      maxMs: 60_000,
      cacheMs: 500,
    });
  });

  afterEach(() => {
    service.close();
    db.close();
    vi.useRealTimers();
  });

  const savedState = () =>
    (
      db.prepare("SELECT deploy_status FROM publishes WHERE id = 'u1'").get() as {
        deploy_status: string | null;
      }
    ).deploy_status;

  it('says why it is unconfigured, per project and per server', async () => {
    await expect(service.get('p2')).resolves.toMatchObject({
      state: 'unconfigured',
      message: 'Este proyecto no tiene una app de Coolify asociada.',
    });
    const bare = createDeployService({ db });
    await expect(bare.get('p1')).resolves.toMatchObject({ state: 'unconfigured' });
    await expect(service.get('nope')).rejects.toMatchObject({ code: 'project_not_found' });
  });

  it('reports the latest deploy with its URL and shares one answer for close requests', async () => {
    const status = await service.get('p1');
    expect(deployStatusSchema.parse(status)).toEqual({
      state: 'running',
      url: 'https://tienda.example.com/',
      commit: 'f'.repeat(40),
      updatedAt: '2026-12-12T10:00:00Z',
      message: null,
    });
    await service.get('p1');
    expect(calls).toBe(1);
    vi.advanceTimersByTime(600);
    await service.get('p1');
    expect(calls).toBe(2);
    latest = null;
    vi.advanceTimersByTime(600);
    await expect(service.get('p1')).resolves.toMatchObject({ state: 'none' });
  });

  it('turns Coolify errors into "unknown" with a Spanish message', async () => {
    failure = new CoolifyError('unauthorized', 'refused');
    await expect(service.get('p1')).resolves.toMatchObject({
      state: 'unknown',
      message: 'Coolify rechazó el token de la API (COOLIFY_API_TOKEN).',
    });
  });

  it('follows a publish from pending to running, announcing each change once', async () => {
    service.watch('p1', COMMIT);
    await vi.advanceTimersByTimeAsync(0);
    // Coolify still shows the old deploy: the publish is waiting to be picked up.
    expect(events.at(-1)).toMatchObject({ state: 'building', commit: COMMIT });
    await expect(service.get('p1')).resolves.toMatchObject({ state: 'building', commit: COMMIT });

    latest = deployment('queued');
    await vi.advanceTimersByTimeAsync(1000);
    latest = deployment('in_progress');
    await vi.advanceTimersByTimeAsync(1000);
    expect(savedState()).toBe('building');
    latest = deployment('finished');
    await vi.advanceTimersByTimeAsync(1000);
    expect(events.map((e) => e.state)).toEqual(['building', 'building', 'building', 'running']);
    expect(savedState()).toBe('running');

    // Done: no more polling.
    const before = calls;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toBe(before);
  });

  it('records a failed deploy of the publish', async () => {
    latest = deployment('failed', COMMIT.slice(0, 12));
    service.watch('p1', COMMIT);
    await vi.advanceTimersByTimeAsync(0);
    expect(events.map((e) => e.state)).toEqual(['failed']);
    expect(savedState()).toBe('failed');
  });

  it('matches a deploy without a commit by its creation time', async () => {
    service.watch('p1', COMMIT);
    await vi.advanceTimersByTimeAsync(0);
    latest = deployment('finished', 'HEAD');
    await vi.advanceTimersByTimeAsync(1000);
    expect(events.at(-1)).toMatchObject({ state: 'running', commit: 'HEAD' });
    expect(savedState()).toBe('running');
  });

  it('gives up when Coolify never starts the deploy, then shows what Coolify has', async () => {
    service.watch('p1', COMMIT);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(events.at(-1)).toMatchObject({ state: 'running', commit: 'f'.repeat(40) });
    expect(savedState()).toBeNull();
    const before = calls;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toBe(before);
  });

  it('keeps polling through Coolify errors until the watch limit', async () => {
    failure = new CoolifyError('unreachable', 'down');
    service.watch('p1', COMMIT);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(events.map((e) => e.state)).toEqual(['unknown']);
    failure = null;
    latest = deployment('finished');
    await vi.advanceTimersByTimeAsync(1000);
    expect(events.at(-1)).toMatchObject({ state: 'running' });
    expect(savedState()).toBe('running');
  });

  it('forget() drops the watch and the cached status when the Coolify app changes', async () => {
    service.watch('p1', COMMIT);
    await vi.advanceTimersByTimeAsync(0);
    await expect(service.get('p1')).resolves.toMatchObject({ state: 'building' });
    db.prepare("UPDATE projects SET coolify_app_uuid = NULL WHERE id = 'p1'").run();
    service.forget('p1');
    const before = calls;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toBe(before);
    await expect(service.get('p1')).resolves.toMatchObject({ state: 'unconfigured' });
  });

  it('a new publish replaces the previous watch, and close stops everything', async () => {
    service.watch('p1', 'b'.repeat(40));
    service.watch('p1', COMMIT);
    await vi.advanceTimersByTimeAsync(0);
    service.close();
    const before = calls;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toBe(before);
  });
});

describe('GET /api/projects/:id/deploy', () => {
  it('answers the status, 404 for an unknown project', async () => {
    const db = new BetterSqlite3(':memory:');
    migrate(db);
    db.prepare(
      `INSERT INTO projects (id, slug, name, repo_url, status) VALUES ('p1', 't', 'T', 'https://github.com/a/t.git', 'ready')`,
    ).run();
    const app = buildApp({
      auth: openAccess,
      projects: {} as ProjectService,
      deploy: createDeployService({ db }),
    });
    const ok = await app.inject({ method: 'GET', url: '/api/projects/p1/deploy' });
    expect(ok.statusCode).toBe(200);
    expect(deployStatusSchema.parse(ok.json()).state).toBe('unconfigured');
    const missing = await app.inject({ method: 'GET', url: '/api/projects/zz/deploy' });
    expect(missing.statusCode).toBe(404);
    await app.close();
    db.close();
  });
});

describe('deploy_status frame', () => {
  it('is part of the socket protocol', () => {
    const frame = {
      type: 'deploy_status',
      deploy: { state: 'building', url: null, commit: COMMIT, updatedAt: null, message: null },
    };
    expect(serverMessageSchema.parse(frame)).toEqual(frame);
  });
});

describe('config', () => {
  const base = { MASTER_KEY: Buffer.alloc(32, 1).toString('base64'), APP_PASSWORD: 'x'.repeat(12) };
  it('takes the Coolify API as a pair', () => {
    expect(loadConfig(base).coolify).toBeUndefined();
    expect(
      loadConfig({ ...base, COOLIFY_API_URL: 'https://c.example.com', COOLIFY_API_TOKEN: 't' })
        .coolify,
    ).toEqual({ url: 'https://c.example.com', token: 't' });
    expect(() => loadConfig({ ...base, COOLIFY_API_URL: 'https://c.example.com' })).toThrow();
    expect(() =>
      loadConfig({ ...base, COOLIFY_API_URL: 'ftp://c.example.com', COOLIFY_API_TOKEN: 't' }),
    ).toThrow();
  });
});

describe('deploys of a workspace (F5-05)', () => {
  const WEB_COMMIT = 'b'.repeat(40);
  let db: Database;
  const latest = new Map<string, CoolifyDeployment | null>();
  const events: DeployStatus[] = [];
  let service: DeployService;

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-13T12:00:00Z') });
    db = new BetterSqlite3(':memory:');
    db.pragma('foreign_keys = ON');
    migrate(db);
    db.prepare(
      `INSERT INTO projects (id, slug, name, repo_url, status, coolify_app_uuid)
       VALUES ('p1', 'tienda', 'Tienda', 'https://github.com/a/api.git', 'ready', 'app-api')`,
    ).run();
    db.prepare(
      `INSERT INTO project_repos (id, project_id, slug, role, repo_url, status, coolify_app_uuid)
       VALUES ('r2', 'p1', 'web', 'frontend', 'https://github.com/a/web.git', 'ready', 'app-web'),
              ('r3', 'p1', 'docs', 'other', 'https://github.com/a/docs.git', 'ready', NULL)`,
    ).run();
    db.prepare(
      `INSERT INTO publishes (id, project_id, repo_id, branch, commit_sha, message, status)
       VALUES ('u1', 'p1', NULL, 'preview', ?, 'feat: x', 'pushed'),
              ('u2', 'p1', 'r2', 'preview', ?, 'feat: x', 'pushed')`,
    ).run(COMMIT, WEB_COMMIT);
    latest.clear();
    events.length = 0;
    const at = new Date().toISOString();
    latest.set('app-api', {
      status: 'finished',
      commit: 'f'.repeat(40),
      createdAt: at,
      updatedAt: at,
    });
    latest.set('app-web', {
      status: 'finished',
      commit: 'e'.repeat(40),
      createdAt: at,
      updatedAt: at,
    });
    service = createDeployService({
      db,
      coolify: {
        latestDeployment: (uuid) => Promise.resolve(latest.get(uuid) ?? null),
        appUrl: (uuid) => Promise.resolve(`https://${uuid}.example.com/`),
      },
      onStatus: (_projectId, status) => events.push(status),
      pollMs: 1000,
      pickupMs: 10_000,
      maxMs: 60_000,
      cacheMs: 0,
    });
  });

  afterEach(() => {
    service.close();
    db.close();
    vi.useRealTimers();
  });

  const saved = (id: string) =>
    (
      db.prepare('SELECT deploy_status FROM publishes WHERE id = ?').get(id) as {
        deploy_status: string | null;
      }
    ).deploy_status;

  it('each repo has its own app and link; the principal looks as before', async () => {
    const api = await service.get('p1');
    expect(api).toMatchObject({ url: 'https://app-api.example.com/' });
    expect(api).not.toHaveProperty('repo');
    await expect(service.get('p1', 'r2')).resolves.toMatchObject({
      repo: 'r2',
      url: 'https://app-web.example.com/',
      commit: 'e'.repeat(40),
    });
    await expect(service.get('p1', 'r3')).resolves.toMatchObject({
      repo: 'r3',
      state: 'unconfigured',
      message: 'Este repo no tiene una app de Coolify asociada.',
    });
    await expect(service.get('p1', 'nope')).rejects.toMatchObject({ code: 'project_not_found' });
  });

  it('follows the deploys of both repos after one publish, each on its own row', async () => {
    service.watch('p1', COMMIT);
    service.watch('p1', WEB_COMMIT, 'r2');
    await vi.advanceTimersByTimeAsync(0);
    // Both wait for Coolify; one watch does not replace the other.
    expect(events.map((e) => [e.repo ?? 'main', e.state])).toEqual([
      ['main', 'building'],
      ['r2', 'building'],
    ]);
    const at = new Date().toISOString();
    latest.set('app-web', { status: 'finished', commit: WEB_COMMIT, createdAt: at, updatedAt: at });
    latest.set('app-api', { status: 'in_progress', commit: COMMIT, createdAt: at, updatedAt: at });
    await vi.advanceTimersByTimeAsync(1000);
    expect(saved('u2')).toBe('running');
    expect(saved('u1')).toBe('building');
    latest.set('app-api', { status: 'failed', commit: COMMIT, createdAt: at, updatedAt: at });
    await vi.advanceTimersByTimeAsync(1000);
    expect(saved('u1')).toBe('failed');
    expect(saved('u2')).toBe('running');
    expect(events.filter((e) => e.repo === 'r2').at(-1)).toMatchObject({ state: 'running' });
  });

  it('forget() of one repo keeps the watch of the other', async () => {
    service.watch('p1', COMMIT);
    service.watch('p1', WEB_COMMIT, 'r2');
    await vi.advanceTimersByTimeAsync(0);
    service.forget('p1', 'r2');
    events.length = 0;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(events.every((e) => e.repo === undefined)).toBe(true);
  });

  it('GET /api/projects/:id/deploy?repo= answers that repo', async () => {
    const app = buildApp({ auth: openAccess, projects: {} as ProjectService, deploy: service });
    const web = await app.inject({ method: 'GET', url: '/api/projects/p1/deploy?repo=r2' });
    expect(deployStatusSchema.parse(web.json())).toMatchObject({ repo: 'r2' });
    const bad = await app.inject({ method: 'GET', url: '/api/projects/p1/deploy?repo=../x' });
    expect(bad.statusCode).toBe(400);
    await app.close();
  });
});
