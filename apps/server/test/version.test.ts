import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { WebSocket } from 'ws';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createAuth } from '../src/auth/index.js';
import { createPasswordAuth } from '../src/auth/password.js';
import { createUserStore } from '../src/auth/users.js';
import type { Database } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import { DEV_VERSIONS, loadVersions, type AppVersions } from '../src/version.js';

const SHA = 'a'.repeat(40);

let base: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'devpod-version-'));
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const stamp = (dir: string, data: object) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'version.json'), JSON.stringify(data));
  return dir;
};

describe('reading the versions of a build (F36)', () => {
  it('takes the web version from what it serves and the server version from itself', () => {
    const web = stamp(join(base, 'web'), {
      app: 'web',
      version: '2.1.0',
      commit: SHA,
      builtAt: '2026-01-02T03:04:05.000Z',
    });
    const server = stamp(join(base, 'server'), {
      app: 'server',
      version: '1.5.3',
      commit: SHA,
      builtAt: '2026-01-02T03:04:06.000Z',
    });
    expect(loadVersions({ webDist: web, serverDir: server })).toEqual({
      web: '2.1.0',
      server: '1.5.3',
      commit: SHA,
      builtAt: '2026-01-02T03:04:06.000Z',
    });
  });

  it('is "dev" without stamps: a development server, or a build that was not stamped', () => {
    expect(loadVersions({ webDist: join(base, 'nada'), serverDir: join(base, 'nada') })).toEqual(
      DEV_VERSIONS,
    );
  });

  it('each one stands on its own', () => {
    const web = stamp(join(base, 'web'), { version: '3.0.0', commit: SHA, builtAt: null });
    const onlyWeb = loadVersions({ webDist: web, serverDir: join(base, 'nada') });
    expect(onlyWeb).toMatchObject({ web: '3.0.0', server: 'dev', commit: SHA });
  });

  it('ignores a stamp that is broken or has something odd as a version', () => {
    const bad = join(base, 'bad');
    mkdirSync(bad);
    writeFileSync(join(bad, 'version.json'), '{ no es json');
    expect(loadVersions({ webDist: bad, serverDir: bad })).toEqual(DEV_VERSIONS);
    for (const version of ['', 'a b', '1.0.0; rm -rf /', 7, null, 'x'.repeat(65)]) {
      const dir = stamp(join(base, 'odd'), { version, commit: SHA });
      expect(loadVersions({ webDist: dir, serverDir: dir }).web, String(version)).toBe('dev');
    }
  });

  it('a commit that is not a hash becomes "unknown"', () => {
    const dir = stamp(join(base, 'c'), { version: '1.0.0', commit: '; DROP', builtAt: 5 });
    expect(loadVersions({ webDist: dir, serverDir: dir })).toMatchObject({
      commit: 'unknown',
      builtAt: null,
    });
  });
});

describe('the version of the app and the browsers that are out of date (F36)', () => {
  let db: Database;
  let app: FastifyInstance;
  const masterKey = randomBytes(32);

  async function start(versions: AppVersions) {
    db = new BetterSqlite3(':memory:');
    migrate(db);
    const auth = createAuth({
      users: createUserStore(db),
      password: createPasswordAuth({ db, password: 'clave-de-prueba-larga', masterKey }),
    });
    app = buildApp({ auth, projects: {} as never, versions });
    await app.listen({ port: 0, host: '127.0.0.1' });
  }
  afterEach(async () => {
    await app.close();
    db.close();
  });

  const LIVE: AppVersions = { web: '2.1.0', server: '1.5.3', commit: SHA, builtAt: 'ahora' };
  const get = (url: string, headers: Record<string, string> = {}) =>
    app.inject({ method: 'GET', url, headers });

  it('GET /api/version is public, says the versions and a short commit, and is never cached', async () => {
    await start(LIVE);
    const response = await get('/api/version');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      web: '2.1.0',
      server: '1.5.3',
      commit: 'aaaaaaa',
      builtAt: 'ahora',
    });
    expect(response.headers['cache-control']).toBe('no-store');
    // Without a session the rest still asks for one.
    expect((await get('/api/projects')).statusCode).toBe(401);
  });

  it('a browser with an older web is told to update, before it is even asked to sign in', async () => {
    await start(LIVE);
    const response = await get('/api/projects', { 'x-devpod-web': '2.0.9' });
    expect(response.statusCode).toBe(426);
    expect(response.json()).toMatchObject({ error: 'client_outdated', web: '2.1.0' });
    expect(response.headers['cache-control']).toBe('no-store');
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { password: 'x' },
      headers: { 'x-devpod-web': '1.0.0' },
    });
    expect(login.statusCode).toBe(426);
  });

  it('a newer web than the server also has to update: it is whatever is served that counts', async () => {
    await start(LIVE);
    expect((await get('/api/projects', { 'x-devpod-web': '2.2.0' })).statusCode).toBe(426);
  });

  it('the same web, no version header, and a development web go through', async () => {
    await start(LIVE);
    expect((await get('/api/projects', { 'x-devpod-web': '2.1.0' })).statusCode).toBe(401);
    expect((await get('/api/projects')).statusCode).toBe(401);
    expect((await get('/api/projects', { 'x-devpod-web': 'dev' })).statusCode).toBe(401);
    expect((await get('/api/projects', { 'x-devpod-web': '' })).statusCode).toBe(401);
  });

  it('the version and health routes answer to any version, so an old browser can find out', async () => {
    await start(LIVE);
    for (const url of ['/api/version', '/api/health']) {
      expect((await get(url, { 'x-devpod-web': '0.0.1' })).statusCode, url).toBe(200);
    }
  });

  it('a development server enforces nothing', async () => {
    await start(DEV_VERSIONS);
    expect((await get('/api/projects', { 'x-devpod-web': '9.9.9' })).statusCode).toBe(401);
    expect((await get('/api/version')).json()).toMatchObject({ web: 'dev', server: 'dev' });
  });

  it('only the web counts: a different server version does not make anyone update', async () => {
    await start({ ...LIVE, server: '9.0.0' });
    expect((await get('/api/projects', { 'x-devpod-web': '2.1.0' })).statusCode).toBe(401);
  });

  it('a WebSocket says its version in the address, and an old one is refused', async () => {
    await start(LIVE);
    const address = app.server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const status = (query: string) =>
      new Promise<number>((resolve) => {
        const socket = new WebSocket(`ws://127.0.0.1:${port}/api/sessions/s1/ws${query}`);
        socket.on('unexpected-response', (_request, response) => resolve(response.statusCode ?? 0));
        socket.on('open', () => {
          socket.close();
          resolve(101);
        });
        socket.on('error', () => undefined);
      });
    expect(await status('?v=2.0.0')).toBe(426);
    // The right one gets as far as the access check (401 without a session).
    expect(await status('?v=2.1.0')).toBe(401);
    expect(await status('')).toBe(401);
  });
});
