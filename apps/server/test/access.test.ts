import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import BetterSqlite3 from 'better-sqlite3';
import type { FastifyInstance, HTTPMethods } from 'fastify';
import type { ProjectDto } from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { TurnQueue } from '../src/agent/queue.js';
import { createRunner } from '../src/agent/runner.js';
import { createSessionService } from '../src/agent/sessions.js';
import { createAgentStore } from '../src/agents/store.js';
import { buildApp } from '../src/app.js';
import { createProjectAccess, ROUTE_POLICIES } from '../src/auth/access.js';
import { createEmailLogin } from '../src/auth/emailCode.js';
import { createAuth, SESSION_COOKIE } from '../src/auth/index.js';
import { createSessionStore } from '../src/auth/password.js';
import { createUserStore } from '../src/auth/users.js';
import type { Database } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import { createProjectPaths } from '../src/projects/paths.js';
import type { ProjectService } from '../src/projects/service.js';
import { SOCKET_CLOSE_GONE } from '@devpod/shared';

let db: Database;
let app: FastifyInstance;
const cookies: Record<string, string> = {};
let chats: { ana: string; beto: string };

const dto = (id: string): ProjectDto => ({
  id,
  slug: id,
  name: id,
  repoUrl: `https://github.com/x/${id}`,
  previewBranch: 'preview',
  coolifyAppUuid: null,
  workflowMode: 'chat',
  status: 'ready',
  statusDetail: null,
  createdAt: '',
  repos: [],
});

beforeEach(async () => {
  db = new BetterSqlite3(':memory:');
  db.pragma('foreign_keys = ON');
  migrate(db);
  const users = createUserStore(db, ['jefa@example.com']);
  users.add('ana@example.com', 'member');
  users.add('beto@example.com', 'member');
  users.add('cata@example.com', 'member');
  const sessionsStore = createSessionStore({ db, method: 'email', key: randomBytes(32) });
  const auth = createAuth({
    users,
    email: {
      login: createEmailLogin({
        db,
        users,
        mailer: { send: () => Promise.resolve() },
        key: randomBytes(32),
      }),
      sessions: sessionsStore,
    },
  });
  for (const name of ['jefa', 'ana', 'beto', 'cata']) {
    const user = users.byEmail(`${name}@example.com`);
    if (!user) throw new Error(name);
    cookies[name] = `${SESSION_COOKIE}=${sessionsStore.create(user.id).token}`;
  }
  const insert = db.prepare(
    "INSERT INTO projects (id, slug, name, repo_url, status, owner_id) VALUES (?, ?, ?, 'u', 'ready', ?)",
  );
  const idOf = (email: string) => users.byEmail(email)?.id ?? null;
  insert.run('p-ana', 'p-ana', 'p-ana', idOf('ana@example.com'));
  insert.run('p-beto', 'p-beto', 'p-beto', idOf('beto@example.com'));
  insert.run('p-old', 'p-old', 'p-old', 'owner');
  const created = dto('p-new');
  const projects: ProjectService = {
    list: () => ['p-ana', 'p-beto', 'p-old', 'p-new'].map(dto),
    get: () => undefined,
    create: () => {
      insert.run('p-new', 'p-new', 'p-new', null);
      return Promise.resolve({ project: created }) as never;
    },
    removeFailed: () => Promise.reject(new Error('not used')),
    purge: () => Promise.reject(new Error('not used')),
    remove: () => Promise.reject(new Error('not used')),
    update: () => Promise.reject(new Error('not used')),
    archive: () => {
      throw new Error('not used');
    },
  };
  const sessions = createSessionService({
    db,
    paths: createProjectPaths('/nonexistent'),
    runner: createRunner(),
    queue: new TurnQueue(),
  });
  chats = { ana: sessions.create('p-ana').id, beto: sessions.create('p-beto').id };
  app = buildApp({
    auth,
    access: createProjectAccess(db),
    projects,
    sessions,
    agents: createAgentStore(db),
    socket: { heartbeatMs: 60_000 },
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
});

afterEach(async () => {
  await app.close();
  db.close();
});

const as = (who: string, method: HTTPMethods, url: string, payload?: unknown) =>
  app.inject({
    method,
    url,
    headers: { cookie: cookies[who] ?? '' },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });

const visible = async (who: string) =>
  (await as(who, 'GET', '/api/projects'))
    .json<ProjectDto[]>()
    .map((p) => `${p.id}:${p.access ?? ''}`);

const openSocket = (who: string, sessionId: string) =>
  new Promise<{ closed: Promise<number> } | number>((resolve) => {
    const port = (app.server.address() as AddressInfo).port;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/sessions/${sessionId}/ws`, {
      headers: { cookie: cookies[who] ?? '' },
    });
    const closed = new Promise<number>((done) => ws.on('close', (code) => done(code)));
    ws.on('open', () => resolve({ closed }));
    ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
    ws.on('error', () => undefined);
  });

describe('projects per person', () => {
  it('each member sees their own projects; an admin sees all', async () => {
    expect(await visible('ana')).toEqual(['p-ana:owner']);
    expect(await visible('beto')).toEqual(['p-beto:owner']);
    expect(await visible('cata')).toEqual([]);
    expect(await visible('jefa')).toEqual(['p-ana:admin', 'p-beto:admin', 'p-old:admin']);
  });

  it("someone else's project looks like one that does not exist", async () => {
    for (const [method, url] of [
      ['GET', '/api/projects/p-beto/sessions'],
      ['POST', '/api/projects/p-beto/sessions'],
      ['PATCH', '/api/projects/p-beto'],
      ['DELETE', '/api/projects/p-beto'],
      ['GET', '/api/projects/p-beto/members'],
      ['GET', `/api/sessions/${chats.beto}/messages`],
      ['POST', `/api/sessions/${chats.beto}/stop`],
      ['DELETE', `/api/sessions/${chats.beto}`],
    ] as const) {
      const res = await as('ana', method, url, method === 'GET' ? undefined : {});
      expect(res.statusCode, `${method} ${url}`).toBe(404);
      expect(res.json()).toEqual({
        error: 'project_not_found',
        message: 'No existe ese proyecto.',
      });
    }
    expect((await as('ana', 'GET', `/api/sessions/${chats.ana}/messages`)).statusCode).toBe(200);
    expect((await as('jefa', 'GET', `/api/sessions/${chats.beto}/messages`)).statusCode).toBe(200);
    expect(await openSocket('ana', chats.beto)).toBe(404);
  });

  it('a new project belongs to whoever created it', async () => {
    const res = await as('cata', 'POST', '/api/projects', {});
    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({ id: 'p-new', access: 'owner' });
    expect(await visible('cata')).toEqual(['p-new:owner']);
    expect(await visible('ana')).toEqual(['p-ana:owner']);
  });

  it('the owner shares by email; a shared person uses it but cannot change who has it', async () => {
    const unknown = await as('beto', 'POST', '/api/projects/p-beto/members', {
      email: 'nadie@example.com',
    });
    expect(unknown.json()).toMatchObject({ error: 'user_not_found' });
    expect(
      (await as('beto', 'POST', '/api/projects/p-beto/members', { email: 'x' })).statusCode,
    ).toBe(400);
    const share = await as('beto', 'POST', '/api/projects/p-beto/members', {
      email: 'Ana@Example.com',
    });
    expect(share.statusCode).toBe(201);
    expect(share.json()).toMatchObject({ email: 'ana@example.com', role: 'member' });
    const again = await as('beto', 'POST', '/api/projects/p-beto/members', {
      email: 'ana@example.com',
    });
    expect(again.statusCode).toBe(409);
    const self = await as('beto', 'POST', '/api/projects/p-beto/members', {
      email: 'beto@example.com',
    });
    expect(self.statusCode).toBe(409);

    expect(await visible('ana')).toEqual(['p-ana:owner', 'p-beto:shared']);
    expect((await as('ana', 'GET', `/api/sessions/${chats.beto}/messages`)).statusCode).toBe(200);
    const members = await as('ana', 'GET', '/api/projects/p-beto/members');
    expect(members.json<{ email: string; role: string }[]>().map((m) => [m.email, m.role])).toEqual(
      [
        ['beto@example.com', 'owner'],
        ['ana@example.com', 'member'],
      ],
    );
    for (const [method, url, body] of [
      ['PATCH', '/api/projects/p-beto', { name: 'mío' }],
      ['DELETE', '/api/projects/p-beto', undefined],
      ['POST', '/api/projects/p-beto/members', { email: 'cata@example.com' }],
    ] as const) {
      const res = await as('ana', method, url, body);
      expect(res.statusCode, `${method} ${url}`).toBe(403);
      expect(res.json()).toMatchObject({ error: 'owner_only' });
    }
    // An admin can share someone else's project.
    const byAdmin = await as('jefa', 'POST', '/api/projects/p-beto/members', {
      email: 'cata@example.com',
    });
    expect(byAdmin.statusCode).toBe(201);
  });

  it("removing someone's access closes their open chat of that project", async () => {
    await as('beto', 'POST', '/api/projects/p-beto/members', { email: 'ana@example.com' });
    const anaId = (await as('ana', 'GET', '/api/auth/me')).json<{ user: { id: string } }>().user.id;
    const socket = await openSocket('ana', chats.beto);
    if (typeof socket === 'number') throw new Error(`upgrade refused: ${socket}`);
    const own = await openSocket('ana', chats.ana);
    if (typeof own === 'number') throw new Error('upgrade refused');
    const res = await as('beto', 'DELETE', `/api/projects/p-beto/members/${anaId}`);
    expect(res.statusCode).toBe(204);
    expect(await socket.closed).toBe(SOCKET_CLOSE_GONE);
    // Her own project's chat stays open.
    const still = await Promise.race([
      own.closed,
      new Promise((resolve) => setTimeout(() => resolve('open'), 200)),
    ]);
    expect(still).toBe('open');
    expect(await visible('ana')).toEqual(['p-ana:owner']);
    expect((await as('beto', 'DELETE', `/api/projects/p-beto/members/${anaId}`)).statusCode).toBe(
      404,
    );
  });

  it('agents: everyone uses them, only admins change them', async () => {
    expect((await as('ana', 'GET', '/api/agents')).statusCode).toBe(200);
    const agent = {
      name: 'revisor',
      description: 'Revisa',
      prompt: 'Revisa el código.',
      tools: null,
      model: 'inherit',
    };
    const denied = await as('ana', 'POST', '/api/agents', agent);
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).toMatchObject({ error: 'admin_only' });
    expect((await as('jefa', 'POST', '/api/agents', agent)).statusCode).toBe(201);
  });
});

describe('route policies', () => {
  it('every policy names a real route, and a route without one stops the server', async () => {
    const stub = {} as never;
    const full = buildApp({
      auth: createAuth({
        users: createUserStore(db),
        cloudflare: { verify: () => Promise.resolve(false) },
      }),
      access: createProjectAccess(db),
      projects: stub,
      repos: stub,
      sessions: stub,
      changes: stub,
      files: stub,
      agents: stub,
      orchestrations: stub,
      connectors: { store: stub, probe: stub },
      githubTokens: stub,
      deploy: stub,
      rollback: stub,
      database: stub,
      context: stub,
      workflows: stub,
      push: stub,
      claude: stub,
      coolify: stub,
      cursor: stub,
    });
    await full.ready();
    for (const key of Object.keys(ROUTE_POLICIES)) {
      const [method, url] = key.split(' ') as [HTTPMethods, string];
      // The password login only exists with APP_PASSWORD, the code login with SMTP.
      if (url === '/api/auth/login' || url.startsWith('/api/auth/email')) continue;
      expect(full.hasRoute({ method, url }), key).toBe(true);
    }
    await full.close();

    const extra = buildApp({
      auth: createAuth({
        users: createUserStore(db),
        cloudflare: { verify: () => Promise.resolve(false) },
      }),
      projects: stub,
    });
    expect(() => extra.get('/api/secreto', async () => 'x')).toThrow(
      /no access policy for GET \/api\/secreto/,
    );
    await extra.close();
  });
});
