import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import BetterSqlite3 from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { TurnQueue } from '../src/agent/queue.js';
import { createRunner } from '../src/agent/runner.js';
import { createSessionService } from '../src/agent/sessions.js';
import { buildApp } from '../src/app.js';
import { createAuth, readCookie, SESSION_COOKIE, type Auth } from '../src/auth/index.js';
import { createCloudflareAccess, type CloudflareAccess } from '../src/auth/cloudflare.js';
import { createPasswordAuth, LoginLimiter, type PasswordAuth } from '../src/auth/password.js';
import { createUserStore } from '../src/auth/users.js';
import type { Database } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import { createProjectPaths } from '../src/projects/paths.js';
import type { ProjectService } from '../src/projects/service.js';
import { CLOSE_UNAUTHORIZED } from '../src/routes/session-socket.js';

const PASSWORD = 'clave-de-prueba-larga';
const masterKey = randomBytes(32);
const TEAM = 'equipo.cloudflareaccess.com';
const AUD = 'aud-de-la-app';

const projects: ProjectService = {
  list: () => [],
  get: () => undefined,
  create: () => Promise.reject(new Error('not used')),
  removeFailed: () => Promise.reject(new Error('not used')),
  purge: () => Promise.reject(new Error('not used')),
  remove: () => Promise.reject(new Error('not used')),
  update: () => Promise.reject(new Error('not used')),
  archive: () => {
    throw new Error('not used');
  },
};

let db: Database;
beforeEach(() => {
  db = new BetterSqlite3(':memory:');
  db.pragma('foreign_keys = ON');
  migrate(db);
});
afterEach(() => db.close());

// One signing key for the "real" team and one for an impostor.
let cfKey: CryptoKey;
let otherKey: CryptoKey;
let cloudflare: CloudflareAccess;
beforeAll(async () => {
  const pair = await generateKeyPair('RS256', { extractable: true });
  cfKey = pair.privateKey;
  otherKey = (await generateKeyPair('RS256')).privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256' };
  cloudflare = createCloudflareAccess({
    teamDomain: `https://${TEAM}/`,
    audience: AUD,
    keys: createLocalJWKSet({ keys: [jwk] }),
  });
});

const accessJwt = (claims: JWTPayload = {}, key: CryptoKey = cfKey, expires = '5m') =>
  new SignJWT({ email: 'yo@example.com', iss: `https://${TEAM}`, aud: AUD, ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setIssuedAt()
    .setExpirationTime(expires)
    .sign(key);

describe('password sessions', () => {
  it('issues a token only for the right password and verifies it', () => {
    const auth = createPasswordAuth({ db, password: PASSWORD, masterKey });
    expect(auth.login('otra-clave-cualquiera')).toBeNull();
    expect(auth.login(`${PASSWORD} `)).toBeNull();
    const session = auth.login(PASSWORD);
    expect(session).not.toBeNull();
    const token = session?.token ?? '';
    expect(token).toMatch(/^[\w-]{43}$/);
    expect(auth.verify(token)).toBe(true);
    expect(auth.verify(`${token}x`)).toBe(false);
    expect(auth.verify('')).toBe(false);
    // The table never holds the token itself.
    const stored = db.prepare('SELECT token_hash FROM auth_sessions').all();
    expect(JSON.stringify(stored)).not.toContain(token);
    auth.logout(token);
    expect(auth.verify(token)).toBe(false);
  });

  it('expires sessions and purges old rows on the next login', () => {
    let now = Date.parse('2026-12-01T00:00:00Z');
    const auth = createPasswordAuth({
      db,
      password: PASSWORD,
      masterKey,
      ttlMs: 1000,
      now: () => now,
    });
    const token = auth.login(PASSWORD)?.token ?? '';
    now += 999;
    expect(auth.verify(token)).toBe(true);
    now += 1;
    expect(auth.verify(token)).toBe(false);
    auth.login(PASSWORD);
    expect(db.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get()).toEqual({ n: 1 });
  });

  it('ends every session when APP_PASSWORD or MASTER_KEY changes', () => {
    const token =
      createPasswordAuth({ db, password: PASSWORD, masterKey }).login(PASSWORD)?.token ?? '';
    expect(createPasswordAuth({ db, password: PASSWORD, masterKey }).verify(token)).toBe(true);
    expect(
      createPasswordAuth({ db, password: 'otra-clave-nueva-larga', masterKey }).verify(token),
    ).toBe(false);
    expect(
      createPasswordAuth({ db, password: PASSWORD, masterKey: randomBytes(32) }).verify(token),
    ).toBe(false);
  });

  it('limits failed logins per window', () => {
    let now = 0;
    const limiter = new LoginLimiter(3, 1000, () => now);
    for (let i = 0; i < 3; i++) {
      expect(limiter.retryAfterMs('a')).toBe(0);
      limiter.fail('a');
      now += 100;
    }
    expect(limiter.retryAfterMs('a')).toBe(700);
    now = 1001;
    expect(limiter.retryAfterMs('a')).toBe(0);
  });

  it('counts per client: a stranger does not lock the owner out', () => {
    const limiter = new LoginLimiter(3, 1000, () => 0, 10);
    for (let i = 0; i < 5; i++) limiter.fail('extraño');
    expect(limiter.retryAfterMs('extraño')).toBeGreaterThan(0);
    expect(limiter.retryAfterMs('dueño')).toBe(0);
  });

  it('still caps everyone together', () => {
    const limiter = new LoginLimiter(3, 1000, () => 0, 10);
    for (let i = 0; i < 10; i++) limiter.fail(`ip-${i}`);
    expect(limiter.retryAfterMs('otra')).toBeGreaterThan(0);
  });

  it('forgets the oldest clients past its bound', () => {
    const limiter = new LoginLimiter(1, 1000, () => 0, 1_000_000, 2);
    limiter.fail('a');
    limiter.fail('b');
    limiter.fail('c');
    expect(limiter.retryAfterMs('a')).toBe(0);
    expect(limiter.retryAfterMs('c')).toBeGreaterThan(0);
  });
});

describe('Cloudflare Access', () => {
  it('accepts a valid token for this application', async () => {
    expect(await cloudflare.verify(await accessJwt())).toBe(true);
  });

  it.each([
    ['another audience', () => accessJwt({ aud: 'otra-app' })],
    ['another issuer', () => accessJwt({ iss: 'https://otro.cloudflareaccess.com' })],
    ['another key', () => accessJwt({}, otherKey)],
    ['an expired token', () => accessJwt({}, cfKey, '-1m')],
    ['an unsigned token', () => Promise.resolve('eyJhbGciOiJub25lIn0.eyJhdWQiOiJ4In0.')],
    ['garbage', () => Promise.resolve('no-es-un-jwt')],
    ['empty', () => Promise.resolve('')],
  ])('rejects %s', async (_name, token) => {
    expect(await cloudflare.verify(await token())).toBe(false);
  });
});

describe('createAuth', () => {
  it('needs at least one layer', () => {
    expect(() => createAuth({ users: createUserStore(db) })).toThrow(/at least one/);
  });

  it('reads cookies', () => {
    expect(readCookie('a=1; devpod_session=xyz ; b=2', SESSION_COOKIE)).toBe('xyz');
    expect(readCookie('devpod_session_x=1', SESSION_COOKIE)).toBeUndefined();
    expect(readCookie(undefined, SESSION_COOKIE)).toBeUndefined();
  });
});

describe('HTTP and WebSocket access', () => {
  let app: FastifyInstance;
  let password: PasswordAuth;
  let sessionId: string;

  async function start(
    layers: { password?: boolean; cloudflare?: boolean },
    limiter?: LoginLimiter,
    heartbeatMs?: number,
    trustProxyHops?: number,
  ) {
    password = createPasswordAuth({ db, password: PASSWORD, masterKey });
    const auth: Auth = createAuth({
      users: createUserStore(db),
      password: layers.password ? password : undefined,
      cloudflare: layers.cloudflare ? cloudflare : undefined,
    });
    db.prepare(
      "INSERT INTO projects (id, slug, name, repo_url, status) VALUES ('p1', 'alpha', 'alpha', 'u', 'ready')",
    ).run();
    const sessions = createSessionService({
      db,
      paths: createProjectPaths('/nonexistent'),
      runner: createRunner(),
      queue: new TurnQueue(),
    });
    sessionId = sessions.create('p1').id;
    app = buildApp({
      auth,
      projects,
      sessions,
      ...(limiter ? { loginLimiter: limiter } : {}),
      ...(heartbeatMs ? { socket: { heartbeatMs } } : {}),
      ...(trustProxyHops ? { trustProxyHops } : {}),
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
  }

  afterEach(async () => {
    await app.close();
  });

  const login = async (pw = PASSWORD, headers: Record<string, string> = {}) =>
    app.inject({ method: 'POST', url: '/api/auth/login', payload: { password: pw }, headers });

  const cookieOf = (res: Awaited<ReturnType<typeof login>>) => {
    const header = res.headers['set-cookie'];
    return `${SESSION_COOKIE}=${readCookie(String(header).split(';')[0], SESSION_COOKIE) ?? ''}`;
  };

  const protectedRoutes = () =>
    [
      ['GET', '/api/projects'],
      ['POST', '/api/projects'],
      ['GET', '/api/projects/p1/sessions'],
      ['POST', '/api/projects/p1/sessions'],
      ['GET', `/api/sessions/${sessionId}/messages`],
      ['POST', `/api/sessions/${sessionId}/stop`],
      ['GET', '/api/auth/me'],
      ['POST', '/api/auth/logout'],
      ['GET', '/api/no-existe'],
      ['GET', '/'],
      ['GET', '/api/health/../projects'],
      ['GET', '/api/health%2F..%2Fprojects'],
    ] as const;

  const upgrade = (headers: Record<string, string> = {}, origin?: string) =>
    new Promise<number>((resolve) => {
      const port = (app.server.address() as AddressInfo).port;
      const ws = new WebSocket(`ws://127.0.0.1:${port}/api/sessions/${sessionId}/ws`, {
        headers,
        ...(origin ? { origin } : {}),
      });
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      ws.on('open', () => {
        ws.close();
        resolve(101);
      });
      ws.on('error', () => undefined);
    });

  /** An open socket; resolves its close code. */
  const openSocket = (headers: Record<string, string>) =>
    new Promise<{ closed: Promise<number> }>((resolve, reject) => {
      const port = (app.server.address() as AddressInfo).port;
      const ws = new WebSocket(`ws://127.0.0.1:${port}/api/sessions/${sessionId}/ws`, { headers });
      const closed = new Promise<number>((done) => ws.on('close', (code) => done(code)));
      ws.on('open', () => resolve({ closed }));
      ws.on('unexpected-response', () => reject(new Error('upgrade refused')));
    });

  it('password: logout closes the sockets opened with that session', async () => {
    await start({ password: true });
    const cookie = cookieOf(await login());
    const other = cookieOf(await login());
    const mine = await openSocket({ cookie });
    const theirs = await openSocket({ cookie: other });
    await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie } });
    expect(await mine.closed).toBe(CLOSE_UNAUTHORIZED);
    // The other session stays open.
    const still = await Promise.race([
      theirs.closed,
      new Promise((resolve) => setTimeout(() => resolve('open'), 200)),
    ]);
    expect(still).toBe('open');
  });

  it('Cloudflare: a socket closes when its Access token expires', async () => {
    await start({ cloudflare: true }, undefined, 100);
    const socket = await openSocket({
      'cf-access-jwt-assertion': await accessJwt({}, cfKey, '1s'),
    });
    const started = Date.now();
    expect(await socket.closed).toBe(CLOSE_UNAUTHORIZED);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('password: without a session every route answers 401, except health', async () => {
    await start({ password: true });
    for (const [method, url] of protectedRoutes()) {
      const res = await app.inject({ method, url, ...(method === 'POST' ? { payload: {} } : {}) });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
      expect(res.json()).toMatchObject({ error: 'unauthorized', modes: ['password'] });
    }
    const forged = await app.inject({
      method: 'GET',
      url: '/api/projects',
      headers: { cookie: `${SESSION_COOKIE}=inventada` },
    });
    expect(forged.statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200);
    expect(await upgrade()).toBe(401);
  });

  it('password: login sets a secure cookie that opens the API and the socket', async () => {
    await start({ password: true });
    const wrong = await login('clave-equivocada-123');
    expect(wrong.statusCode).toBe(401);
    expect(wrong.headers['set-cookie']).toBeUndefined();

    const ok = await login();
    expect(ok.statusCode).toBe(204);
    const setCookie = String(ok.headers['set-cookie']);
    expect(setCookie).toMatch(/^devpod_session=[\w-]{43}; /);
    for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/', 'Max-Age=2592000']) {
      expect(setCookie).toContain(flag);
    }
    const cookie = cookieOf(ok);
    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    expect(me.json()).toEqual({
      authenticated: true,
      modes: ['password'],
      user: { id: 'owner', email: null, name: 'Acceso con contraseña', role: 'admin' },
    });
    const list = await app.inject({ method: 'GET', url: '/api/projects', headers: { cookie } });
    expect(list.statusCode).toBe(200);
    expect(await upgrade({ cookie })).toBe(101);

    const out = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie } });
    expect(out.statusCode).toBe(204);
    expect(String(out.headers['set-cookie'])).toContain('Max-Age=0');
    expect(
      (await app.inject({ method: 'GET', url: '/api/projects', headers: { cookie } })).statusCode,
    ).toBe(401);
    expect(await upgrade({ cookie })).toBe(401);
  });

  it('password: blocks logins after too many failures, even with the right password', async () => {
    await start({ password: true }, new LoginLimiter(3, 60_000));
    for (let i = 0; i < 3; i++) expect((await login('mala-clave-numero-x')).statusCode).toBe(401);
    const blocked = await login();
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(
      (await app.inject({ method: 'POST', url: '/api/auth/login', payload: {} })).statusCode,
    ).toBe(429);
  });

  it('password: behind the proxy, the limit is per client address', async () => {
    await start({ password: true }, new LoginLimiter(2, 60_000), undefined, 1);
    const from = (ip: string) => ({ 'x-forwarded-for': ip });
    for (let i = 0; i < 2; i++) await login('mala-clave-numero-x', from('203.0.113.9'));
    expect((await login(PASSWORD, from('203.0.113.9'))).statusCode).toBe(429);
    expect((await login(PASSWORD, from('198.51.100.7'))).statusCode).toBe(204);
    // An address the client wrote itself before the proxy's is not believed.
    expect((await login(PASSWORD, from('1.2.3.4, 203.0.113.9'))).statusCode).toBe(429);
  });

  it('rejects requests and sockets from another site', async () => {
    await start({ password: true });
    const cookie = cookieOf(await login());
    const host = { host: 'devpod.example.com' };
    const cross = await app.inject({
      method: 'POST',
      url: `/api/sessions/${sessionId}/stop`,
      headers: { ...host, cookie, origin: 'https://malo.example.net' },
    });
    expect(cross.statusCode).toBe(403);
    const crossLogin = await login(PASSWORD, { ...host, origin: 'https://malo.example.net' });
    expect(crossLogin.statusCode).toBe(403);
    const same = await app.inject({
      method: 'POST',
      url: `/api/sessions/${sessionId}/stop`,
      headers: { ...host, cookie, origin: 'https://devpod.example.com' },
    });
    expect(same.statusCode).toBe(200);
    expect(await upgrade({ cookie }, 'https://malo.example.net')).toBe(403);
  });

  it('Cloudflare: needs a valid Access JWT on every route and the socket', async () => {
    await start({ cloudflare: true });
    for (const [method, url] of protectedRoutes()) {
      const res = await app.inject({ method, url, ...(method === 'POST' ? { payload: {} } : {}) });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
    }
    const bad = { 'cf-access-jwt-assertion': await accessJwt({ aud: 'otra' }) };
    expect(
      (await app.inject({ method: 'GET', url: '/api/projects', headers: bad })).statusCode,
    ).toBe(401);
    const good = { 'cf-access-jwt-assertion': await accessJwt() };
    expect(
      (await app.inject({ method: 'GET', url: '/api/projects', headers: good })).statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: 'GET', url: '/api/auth/me', headers: good })).json(),
    ).toEqual({
      authenticated: true,
      modes: ['cloudflare'],
      user: { id: 'owner', email: null, name: 'Acceso con contraseña', role: 'admin' },
    });
    // No password login in this mode.
    expect((await login(PASSWORD, good)).statusCode).toBe(404);
    expect(await upgrade()).toBe(401);
    expect(await upgrade(good)).toBe(101);
  });

  it('both layers: login and every route also need Cloudflare', async () => {
    await start({ password: true, cloudflare: true });
    expect((await login()).statusCode).toBe(401);
    const cf = { 'cf-access-jwt-assertion': await accessJwt() };
    const ok = await login(PASSWORD, cf);
    expect(ok.statusCode).toBe(204);
    const cookie = cookieOf(ok);
    expect(
      (await app.inject({ method: 'GET', url: '/api/projects', headers: { cookie } })).statusCode,
    ).toBe(401);
    expect(
      (await app.inject({ method: 'GET', url: '/api/projects', headers: cf })).statusCode,
    ).toBe(401);
    expect(
      (await app.inject({ method: 'GET', url: '/api/projects', headers: { ...cf, cookie } }))
        .statusCode,
    ).toBe(200);
    expect(await upgrade({ cookie })).toBe(401);
    expect(await upgrade({ ...cf, cookie })).toBe(101);
  });
});
