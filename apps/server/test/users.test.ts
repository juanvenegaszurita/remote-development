import { randomBytes } from 'node:crypto';
import BetterSqlite3 from 'better-sqlite3';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createGoogleLogin, GoogleLoginError } from '../src/auth/google.js';
import { createAuth, OAUTH_COOKIE, readCookie, SESSION_COOKIE } from '../src/auth/index.js';
import { createPasswordAuth, createSessionStore, LoginLimiter } from '../src/auth/password.js';
import { createUserStore } from '../src/auth/users.js';
import type { Database } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import type { ProjectService } from '../src/projects/service.js';

const CLIENT_ID = 'cliente.apps.googleusercontent.com';
const REDIRECT = 'https://devpod.example.com/api/auth/google/callback';
const PASSWORD = 'clave-de-prueba-larga';

const projects: ProjectService = {
  list: () => [],
  get: () => undefined,
  create: () => Promise.reject(new Error('not used')),
  removeFailed: () => Promise.reject(new Error('not used')),
  remove: () => Promise.reject(new Error('not used')),
  update: () => Promise.reject(new Error('not used')),
  archive: () => {
    throw new Error('not used');
  },
};

let googleKey: CryptoKey;
let otherKey: CryptoKey;
let keys: ReturnType<typeof createLocalJWKSet>;
beforeAll(async () => {
  const pair = await generateKeyPair('RS256', { extractable: true });
  googleKey = pair.privateKey;
  otherKey = (await generateKeyPair('RS256')).privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'g1', alg: 'RS256' };
  keys = createLocalJWKSet({ keys: [jwk] });
});

/** What the fake Google puts in the next ID token (the nonce comes from the login). */
let nextClaims: (nonce: string) => JWTPayload & { key?: CryptoKey };
/** The form the server sent to the token endpoint. */
let lastExchange: URLSearchParams | null;
/** nonce of each state, read from the authorize URL. */
const nonces = new Map<string, string>();

const identity =
  (sub: string, email: string, extra: JWTPayload = {}) =>
  (nonce: string) => ({
    sub,
    email,
    email_verified: true,
    name: email.split('@')[0],
    nonce,
    ...extra,
  });

const fakeFetch: typeof fetch = async (_url, init) => {
  lastExchange = new URLSearchParams(String(init?.body));
  const code = lastExchange.get('code') ?? '';
  const nonce = nonces.get(code) ?? '';
  const { key, ...claims } = nextClaims(nonce);
  const token = await new SignJWT({
    iss: 'https://accounts.google.com',
    aud: CLIENT_ID,
    ...claims,
  })
    .setProtectedHeader({ alg: 'RS256', kid: 'g1' })
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(key ?? googleKey);
  return new Response(JSON.stringify({ id_token: token, access_token: 'x' }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
};

let db: Database;
let app: FastifyInstance;

async function start(options: { password?: boolean; limiter?: LoginLimiter } = {}) {
  const users = createUserStore(db, ['jefa@example.com']);
  const auth = createAuth({
    users,
    google: {
      login: createGoogleLogin({
        clientId: CLIENT_ID,
        clientSecret: 'secreto',
        redirectUri: REDIRECT,
        keys,
        fetch: fakeFetch,
      }),
      sessions: createSessionStore({ db, method: 'google', key: randomBytes(32) }),
    },
    password: options.password
      ? createPasswordAuth({ db, password: PASSWORD, masterKey: randomBytes(32) })
      : undefined,
  });
  app = buildApp({ auth, projects, ...(options.limiter ? { loginLimiter: options.limiter } : {}) });
  await app.ready();
}

beforeEach(() => {
  db = new BetterSqlite3(':memory:');
  db.pragma('foreign_keys = ON');
  migrate(db);
  lastExchange = null;
  nonces.clear();
  nextClaims = identity('sub-jefa', 'jefa@example.com');
});
afterEach(async () => {
  await app.close();
  db.close();
});

const setCookies = (res: LightMyRequestResponse): string[] => {
  const header = res.headers['set-cookie'];
  return header === undefined ? [] : Array.isArray(header) ? header : [String(header)];
};
const cookieValue = (res: LightMyRequestResponse, name: string) => {
  for (const line of setCookies(res)) {
    const value = readCookie(line.split(';')[0], name);
    if (value !== undefined) return value;
  }
  return undefined;
};

/** Starts a login; the fake Google remembers its nonce under code "code-<state>". */
async function begin() {
  const res = await app.inject({ method: 'GET', url: '/api/auth/google' });
  expect(res.statusCode).toBe(302);
  const url = new URL(String(res.headers.location));
  const state = url.searchParams.get('state') ?? '';
  nonces.set(`code-${state}`, url.searchParams.get('nonce') ?? '');
  return { url, state, binding: cookieValue(res, OAUTH_COOKIE) ?? '', res };
}

async function callback(query: string, binding?: string) {
  return app.inject({
    method: 'GET',
    url: `/api/auth/google/callback?${query}`,
    headers: binding === undefined ? {} : { cookie: `${OAUTH_COOKIE}=${binding}` },
  });
}

/** A whole login; the session cookie or the login error. */
async function googleLogin() {
  const { state, binding } = await begin();
  const res = await callback(`code=code-${state}&state=${state}`, binding);
  expect(res.statusCode).toBe(302);
  const location = String(res.headers.location);
  const token = cookieValue(res, SESSION_COOKIE);
  return {
    location,
    error: new URL(location, 'https://x').searchParams.get('login_error'),
    cookie: token ? `${SESSION_COOKIE}=${token}` : undefined,
  };
}

const me = (cookie: string | undefined) =>
  app.inject({ method: 'GET', url: '/api/auth/me', headers: cookie ? { cookie } : {} });

describe('Google sign-in', () => {
  it('sends the browser to Google with PKCE, state and nonce, and a Lax cookie', async () => {
    await start();
    const { url, binding, res } = await begin();
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT,
      response_type: 'code',
      scope: 'openid email profile',
      code_challenge_method: 'S256',
    });
    expect(url.searchParams.get('code_challenge')).toMatch(/^[\w-]{43}$/);
    expect(binding).toMatch(/^[\w-]{43}$/);
    const line = setCookies(res).join('');
    for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/api/auth/google']) {
      expect(line).toContain(flag);
    }
  });

  it('lets an admin of ADMIN_EMAILS in and ties the account to it', async () => {
    await start();
    const login = await googleLogin();
    expect(login.location).toBe('/');
    expect(lastExchange?.get('code_verifier')).toMatch(/^[\w-]{43}$/);
    expect(lastExchange?.get('redirect_uri')).toBe(REDIRECT);
    const res = await me(login.cookie);
    expect(res.json()).toMatchObject({
      modes: ['google'],
      user: { email: 'jefa@example.com', name: 'jefa', role: 'admin' },
    });
    // Another Google account with the same email is not let in.
    nextClaims = identity('sub-impostora', 'jefa@example.com');
    expect((await googleLogin()).error).toBe('not_invited');
  });

  it('refuses an account nobody invited', async () => {
    await start();
    nextClaims = identity('sub-x', 'extrana@example.com');
    const login = await googleLogin();
    expect(login.error).toBe('not_invited');
    expect(login.cookie).toBeUndefined();
  });

  it('finishes a login only in the browser that started it, once', async () => {
    await start();
    const { state, binding } = await begin();
    const query = `code=code-${state}&state=${state}`;
    expect((await callback(query)).headers.location).toBe('/?login_error=expired');
    // The failed try used the state up.
    expect((await callback(query, binding)).headers.location).toBe('/?login_error=expired');

    const second = await begin();
    const other = await begin();
    expect(
      (await callback(`code=code-${second.state}&state=${second.state}`, other.binding)).headers
        .location,
    ).toBe('/?login_error=expired');
    expect((await callback('code=x&state=inventado', other.binding)).headers.location).toBe(
      '/?login_error=expired',
    );
  });

  it.each([
    ['another nonce', (n: string) => ({ ...identity('s', 'jefa@example.com')(n), nonce: 'x' })],
    ['another audience', identity('s', 'jefa@example.com', { aud: 'otro-cliente' })],
    ['another issuer', identity('s', 'jefa@example.com', { iss: 'https://evil.example.com' })],
    ['an email not verified', identity('s', 'jefa@example.com', { email_verified: false })],
    [
      'a token signed by someone else',
      (n: string) => ({ ...identity('s', 'jefa@example.com')(n), key: otherKey }),
    ],
  ])('rejects an ID token with %s', async (_name, claims) => {
    await start();
    nextClaims = claims;
    const login = await googleLogin();
    expect(login.error).toBe('failed');
    expect(login.cookie).toBeUndefined();
  });

  it('says when the person cancelled at Google', async () => {
    await start();
    const { state, binding } = await begin();
    const res = await callback(`error=access_denied&state=${state}`, binding);
    expect(res.headers.location).toBe('/?login_error=denied');
    expect(lastExchange).toBeNull();
  });

  it('limits failed logins per client', async () => {
    await start({ limiter: new LoginLimiter(2, 60_000) });
    nextClaims = identity('sub-x', 'extrana@example.com');
    await googleLogin();
    await googleLogin();
    const res = await app.inject({ method: 'GET', url: '/api/auth/google' });
    expect(res.headers.location).toBe('/?login_error=too_many');
  });

  it('keeps the password next to Google, and logout ends a Google session', async () => {
    await start({ password: true });
    const password = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { password: PASSWORD },
    });
    expect(password.statusCode).toBe(204);
    const owner = `${SESSION_COOKIE}=${cookieValue(password, SESSION_COOKIE) ?? ''}`;
    expect((await me(owner)).json()).toMatchObject({
      modes: ['password', 'google'],
      user: { id: 'owner', role: 'admin' },
    });
    const { cookie } = await googleLogin();
    await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: cookie ?? '' },
    });
    expect((await me(cookie)).statusCode).toBe(401);
    expect((await me(owner)).statusCode).toBe(200);
  });

  it('the Google routes are not there without a Google client', async () => {
    const auth = createAuth({
      users: createUserStore(db),
      password: createPasswordAuth({ db, password: PASSWORD, masterKey: randomBytes(32) }),
    });
    app = buildApp({ auth, projects });
    // Like any unknown route: 401 without a session, never a redirect to Google.
    const res = await app.inject({ method: 'GET', url: '/api/auth/google' });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ modes: ['password'] });
  });

  it('GoogleLoginError keeps its code', () => {
    expect(new GoogleLoginError('denied', 'x').code).toBe('denied');
  });
});

describe('/api/users', () => {
  async function asAdmin() {
    await start();
    const { cookie } = await googleLogin();
    return { cookie: cookie ?? '' };
  }

  it('an admin invites, lists, changes and removes people', async () => {
    const admin = await asAdmin();
    const add = await app.inject({
      method: 'POST',
      url: '/api/users',
      headers: admin,
      payload: { email: ' Ana@Example.com ' },
    });
    expect(add.statusCode).toBe(201);
    const ana = add.json<{ id: string }>();
    expect(add.json()).toMatchObject({ email: 'ana@example.com', role: 'member', fromEnv: false });
    const dup = await app.inject({
      method: 'POST',
      url: '/api/users',
      headers: admin,
      payload: { email: 'ana@example.com' },
    });
    expect(dup.statusCode).toBe(409);
    const bad = await app.inject({
      method: 'POST',
      url: '/api/users',
      headers: admin,
      payload: { email: 'no-es-correo' },
    });
    expect(bad.statusCode).toBe(400);

    const list = await app.inject({ method: 'GET', url: '/api/users', headers: admin });
    expect(
      list.json<{ email: string; fromEnv: boolean }[]>().map((u) => [u.email, u.fromEnv]),
    ).toEqual([
      ['jefa@example.com', true],
      ['ana@example.com', false],
    ]);

    // Ana logs in, and is a member: she cannot see the people.
    nextClaims = identity('sub-ana', 'ana@example.com');
    const anaLogin = await googleLogin();
    expect((await me(anaLogin.cookie)).json()).toMatchObject({ user: { role: 'member' } });
    const forbidden = await app.inject({
      method: 'GET',
      url: '/api/users',
      headers: { cookie: anaLogin.cookie ?? '' },
    });
    expect(forbidden.statusCode).toBe(403);

    const promote = await app.inject({
      method: 'PATCH',
      url: `/api/users/${ana.id}`,
      headers: admin,
      payload: { role: 'admin' },
    });
    expect(promote.json()).toMatchObject({ role: 'admin' });
    expect((await me(anaLogin.cookie)).json()).toMatchObject({ user: { role: 'admin' } });

    const remove = await app.inject({
      method: 'DELETE',
      url: `/api/users/${ana.id}`,
      headers: admin,
    });
    expect(remove.statusCode).toBe(204);
    // Her session ended with her.
    expect((await me(anaLogin.cookie)).statusCode).toBe(401);
    expect((await googleLogin()).error).toBe('not_invited');
  });

  it('nobody changes their own access or an admin of ADMIN_EMAILS', async () => {
    const admin = await asAdmin();
    const self = (await me(admin.cookie)).json<{ user: { id: string } }>().user.id;
    for (const req of [
      { method: 'PATCH' as const, payload: { role: 'member' } },
      { method: 'DELETE' as const },
    ]) {
      const res = await app.inject({ ...req, url: `/api/users/${self}`, headers: admin });
      expect(res.statusCode).toBe(409);
    }
    const other = await app.inject({
      method: 'POST',
      url: '/api/users',
      headers: admin,
      payload: { email: 'otra@example.com', role: 'admin' },
    });
    const otherId = other.json<{ id: string }>().id;
    nextClaims = identity('sub-otra', 'otra@example.com');
    const otra = await googleLogin();
    const res = await app.inject({
      method: 'DELETE',
      url: `/api/users/${self}`,
      headers: { cookie: otra.cookie ?? '' },
    });
    expect(res.json()).toMatchObject({ error: 'user_from_env' });
    expect(
      (await app.inject({ method: 'DELETE', url: '/api/users/owner', headers: admin })).statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: 'DELETE', url: `/api/users/${otherId}`, headers: admin }))
        .statusCode,
    ).toBe(204);
  });
});

describe('user store', () => {
  it('follows an email change at Google, unless another person has that email', () => {
    const users = createUserStore(db);
    users.add('ana@example.com', 'member');
    users.add('bea@example.com', 'member');
    const ana = users.googleLogin({ sub: 's-ana', email: 'ana@example.com', name: 'Ana' });
    expect(ana?.email).toBe('ana@example.com');
    expect(users.googleLogin({ sub: 's-ana', email: 'ANA@nuevo.com', name: '' })).toMatchObject({
      email: 'ana@nuevo.com',
      name: 'Ana',
    });
    expect(users.googleLogin({ sub: 's-ana', email: 'bea@example.com', name: 'Ana' })?.email).toBe(
      'ana@nuevo.com',
    );
    // The owner of the password cannot be taken with Google.
    expect(users.googleLogin({ sub: 's-x', email: 'owner', name: '' })).toBeNull();
  });

  it('makes the ADMIN_EMAILS admins again on start', () => {
    const users = createUserStore(db);
    const jefa = users.add('jefa@example.com', 'member');
    createUserStore(db, ['JEFA@example.com']);
    expect(users.get(jefa.id)?.role).toBe('admin');
  });
});
