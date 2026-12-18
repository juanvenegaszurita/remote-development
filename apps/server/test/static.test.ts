import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createAuth } from '../src/auth/index.js';
import { createPasswordAuth } from '../src/auth/password.js';
import { createUserStore } from '../src/auth/users.js';
import type { Database } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import type { ProjectService } from '../src/projects/service.js';
import { CONTENT_SECURITY_POLICY, contentSecurityPolicy } from '../src/web/static.js';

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

let dir: string;
let db: Database;
let app: FastifyInstance;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'devpod-web-'));
  const dist = join(dir, 'dist');
  mkdirSync(join(dist, 'assets'), { recursive: true });
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>DevPod</title>');
  writeFileSync(join(dist, 'assets', 'index-abc123.js'), 'console.log(1)');
  writeFileSync(join(dist, 'favicon.svg'), '<svg/>');
  writeFileSync(join(dist, 'sw.js'), 'self.addEventListener("fetch", () => {})');
  writeFileSync(join(dist, 'manifest.webmanifest'), '{}');
  mkdirSync(join(dist, 'icons'));
  writeFileSync(join(dist, 'icons', 'icon-192.png'), Buffer.from([0x89, 0x50]));
  writeFileSync(join(dir, 'secret.txt'), 'no');
  symlinkSync(join(dir, 'secret.txt'), join(dist, 'leak.txt'));
  db = new BetterSqlite3(':memory:');
  migrate(db);
  const auth = createAuth({
    users: createUserStore(db),
    password: createPasswordAuth({
      db,
      password: 'clave-larga-de-prueba',
      masterKey: Buffer.alloc(32, 1),
    }),
  });
  app = buildApp({ auth, projects, webDist: dist });
});

afterEach(async () => {
  await app.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('PWA files', () => {
  it('serves the app without a session, with a strict CSP', async () => {
    for (const url of ['/', '/index.html']) {
      const res = await app.inject({ method: 'GET', url, headers: { host: 'devpod.example.com' } });
      expect(res.statusCode, url).toBe(200);
      expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
      expect(res.headers['content-security-policy']).toBe(
        CONTENT_SECURITY_POLICY.replace(
          "connect-src 'self'",
          "connect-src 'self' wss://devpod.example.com",
        ),
      );
      expect(res.headers['cache-control']).toBe('no-cache');
      expect(res.headers['x-frame-options']).toBe('DENY');
      expect(res.body).toContain('<title>DevPod</title>');
    }
    const head = await app.inject({ method: 'HEAD', url: '/' });
    expect(head.statusCode).toBe(200);
  });

  it('names only a plain Host in the CSP (older Safari needs wss:// spelled out)', () => {
    expect(contentSecurityPolicy('DevPod.example.com:8443')).toContain(
      "connect-src 'self' wss://devpod.example.com:8443;",
    );
    for (const bad of [undefined, 'x; script-src *', 'a b', 'evil.com/path', '']) {
      expect(contentSecurityPolicy(bad)).toBe(CONTENT_SECURITY_POLICY);
    }
  });

  it('caches hashed bundles forever and sends the right types', async () => {
    const js = await app.inject({ method: 'GET', url: '/assets/index-abc123.js' });
    expect(js.statusCode).toBe(200);
    expect(js.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect(js.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(js.headers['x-content-type-options']).toBe('nosniff');
    const svg = await app.inject({ method: 'GET', url: '/favicon.svg' });
    expect(svg.headers['content-type']).toBe('image/svg+xml');
  });

  it('serves the installable bits publicly, the service worker always revalidated', async () => {
    const sw = await app.inject({ method: 'GET', url: '/sw.js' });
    expect(sw.statusCode).toBe(200);
    expect(sw.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect(sw.headers['cache-control']).toBe('no-cache');
    const manifest = await app.inject({ method: 'GET', url: '/manifest.webmanifest' });
    expect(manifest.headers['content-type']).toBe('application/manifest+json; charset=utf-8');
    const icon = await app.inject({ method: 'GET', url: '/icons/icon-192.png' });
    expect(icon.statusCode).toBe(200);
    expect(icon.headers['content-type']).toBe('image/png');
  });

  it('keeps the API and everything else behind the access check', async () => {
    for (const url of [
      '/api/projects',
      '/api/auth/me',
      '/leak.txt',
      '/secret.txt',
      '/assets/../../secret.txt',
      '/assets/otro.js',
      '/p/123',
    ]) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(401);
    }
  });

  it('serves only the API when the build is missing', async () => {
    const auth = createAuth({
      users: createUserStore(db),
      password: createPasswordAuth({
        db,
        password: 'clave-larga-de-prueba',
        masterKey: Buffer.alloc(32, 1),
      }),
    });
    const apiOnly = buildApp({ auth, projects, webDist: join(dir, 'no-existe') });
    expect((await apiOnly.inject({ method: 'GET', url: '/' })).statusCode).toBe(401);
    expect((await apiOnly.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200);
    await apiOnly.close();
  });
});
