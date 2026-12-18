import { randomBytes } from 'node:crypto';
import BetterSqlite3 from 'better-sqlite3';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import {
  CODE_TTL_MS,
  createEmailLogin,
  createResendMailer,
  loginCodeMail,
  RESEND_AFTER_MS,
  type MailMessage,
} from '../src/auth/emailCode.js';
import { createAuth, readCookie, SESSION_COOKIE } from '../src/auth/index.js';
import { createPasswordAuth, createSessionStore, LoginLimiter } from '../src/auth/password.js';
import { createUserStore, type UserStore } from '../src/auth/users.js';
import type { Database } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import type { ProjectService } from '../src/projects/service.js';

const PASSWORD = 'clave-de-prueba-larga';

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
let app: FastifyInstance;
let users: UserStore;
/** What the fake mail server got. */
let outbox: MailMessage[];
let clock: number;

async function start(options: { password?: boolean; limiter?: LoginLimiter } = {}) {
  users = createUserStore(db, ['jefa@example.com']);
  const auth = createAuth({
    users,
    email: {
      login: createEmailLogin({
        db,
        users,
        mailer: {
          send: (message) => {
            outbox.push(message);
            return Promise.resolve();
          },
        },
        key: randomBytes(32),
        now: () => clock,
      }),
      sessions: createSessionStore({ db, method: 'email', key: randomBytes(32) }),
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
  outbox = [];
  clock = Date.now();
});
afterEach(async () => {
  await app.close();
  db.close();
});

const askCode = (email: string) =>
  app.inject({ method: 'POST', url: '/api/auth/email/code', payload: { email } });
const sendCode = (email: string, code: string) =>
  app.inject({ method: 'POST', url: '/api/auth/email/login', payload: { email, code } });
const codeIn = (message: MailMessage | undefined) =>
  /\b(\d{6})\b/.exec(message?.text ?? '')?.[1] ?? '';
const cookieOf = (res: LightMyRequestResponse) => {
  const token = readCookie(String(res.headers['set-cookie']).split(';')[0], SESSION_COOKIE);
  return token ? `${SESSION_COOKIE}=${token}` : undefined;
};
const me = (cookie: string | undefined) =>
  app.inject({ method: 'GET', url: '/api/auth/me', headers: cookie ? { cookie } : {} });

/** A whole login: the session cookie. */
async function login(email: string) {
  await askCode(email);
  const res = await sendCode(email, codeIn(outbox.at(-1)));
  expect(res.statusCode).toBe(204);
  return cookieOf(res) ?? '';
}

describe('login with a code by email', () => {
  it('emails a 6-digit code to an invited person, and the code opens a session', async () => {
    await start();
    const asked = await askCode(' Jefa@Example.com ');
    expect(asked.statusCode).toBe(204);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ to: 'jefa@example.com' });
    expect(outbox[0]?.subject).toMatch(/^Tu código de DevPod: \d{6}$/);
    const code = codeIn(outbox[0]);

    const wrong = await sendCode('jefa@example.com', code === '000000' ? '111111' : '000000');
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json()).toMatchObject({ error: 'invalid_code' });

    const ok = await sendCode('jefa@example.com', code);
    expect(ok.statusCode).toBe(204);
    const setCookie = String(ok.headers['set-cookie']);
    for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict']) expect(setCookie).toContain(flag);
    expect((await me(cookieOf(ok))).json()).toMatchObject({
      modes: ['email'],
      user: { email: 'jefa@example.com', role: 'admin' },
    });
    // Once only.
    expect((await sendCode('jefa@example.com', code)).statusCode).toBe(401);
    expect(users.list()[0]?.lastLoginAt).not.toBeNull();
  });

  it('answers the same for an email nobody invited, and sends nothing', async () => {
    await start();
    const res = await askCode('extrana@example.com');
    expect(res.statusCode).toBe(204);
    expect(outbox).toHaveLength(0);
    expect((await sendCode('extrana@example.com', '123456')).statusCode).toBe(401);
    // The password's user has no email to log in with.
    expect((await askCode('owner')).statusCode).toBe(400);
  });

  it('a code expires, and dies after 5 wrong tries', async () => {
    await start();
    await askCode('jefa@example.com');
    const code = codeIn(outbox[0]);
    clock += CODE_TTL_MS + 1;
    expect((await sendCode('jefa@example.com', code)).statusCode).toBe(401);

    clock += RESEND_AFTER_MS;
    await askCode('jefa@example.com');
    const second = codeIn(outbox[1]);
    const bad = second === '999999' ? '999998' : '999999';
    for (let i = 0; i < 5; i++) await sendCode('jefa@example.com', bad);
    expect((await sendCode('jefa@example.com', second)).statusCode).toBe(401);
  });

  it('does not send another code within 30 seconds; a new one replaces the old', async () => {
    await start();
    await askCode('jefa@example.com');
    await askCode('jefa@example.com');
    expect(outbox).toHaveLength(1);
    clock += RESEND_AFTER_MS + 1;
    await askCode('jefa@example.com');
    expect(outbox).toHaveLength(2);
    const [first, second] = [codeIn(outbox[0]), codeIn(outbox[1])];
    if (first !== second) {
      expect((await sendCode('jefa@example.com', first)).statusCode).toBe(401);
    }
    expect((await sendCode('jefa@example.com', second)).statusCode).toBe(204);
  });

  it('rejects malformed input', async () => {
    await start();
    expect((await askCode('no-es-correo')).statusCode).toBe(400);
    expect((await sendCode('jefa@example.com', '12ab56')).statusCode).toBe(401);
  });

  it('limits codes asked for and wrong codes per client', async () => {
    await start({ limiter: new LoginLimiter(2, 60_000) });
    for (let i = 0; i < 5; i++) await askCode(`x${i}@example.com`);
    expect((await askCode('jefa@example.com')).statusCode).toBe(429);
    await sendCode('jefa@example.com', '000001');
    await sendCode('jefa@example.com', '000002');
    expect((await sendCode('jefa@example.com', '000003')).statusCode).toBe(429);
  });

  it('a code that could not be sent is thrown away', async () => {
    users = createUserStore(db, ['jefa@example.com']);
    const errors: unknown[] = [];
    const login = createEmailLogin({
      db,
      users,
      mailer: { send: () => Promise.reject(new Error('smtp down')) },
      key: randomBytes(32),
      onError: (error) => errors.push(error),
    });
    login.request('jefa@example.com');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(errors).toHaveLength(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM login_codes').get()).toEqual({ n: 0 });
    app = buildApp({
      auth: createAuth({
        users,
        password: createPasswordAuth({ db, password: PASSWORD, masterKey: randomBytes(32) }),
      }),
      projects,
    });
  });

  it('keeps the password next to the codes, and logout ends a code session', async () => {
    await start({ password: true });
    const password = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { password: PASSWORD },
    });
    const owner = cookieOf(password);
    expect((await me(owner)).json()).toMatchObject({
      modes: ['password', 'email'],
      user: { id: 'owner', role: 'admin' },
    });
    const cookie = await login('jefa@example.com');
    await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie } });
    expect((await me(cookie)).statusCode).toBe(401);
    expect((await me(owner)).statusCode).toBe(200);
  });

  it('the mail says only the code and how long it lasts', () => {
    const mail = loginCodeMail('042017');
    expect(mail.subject).toBe('Tu código de DevPod: 042017');
    expect(mail.text).toContain('10 minutos');
  });
});

describe('Resend', () => {
  it('posts the mail to its API with the key, a User-Agent and an idempotency key', async () => {
    const requests: { url: string; init: RequestInit }[] = [];
    const mailer = createResendMailer({
      apiKey: 're_secreta',
      from: 'DevPod <devpod@example.com>',
      fetch: (url, init) => {
        requests.push({ url: String(url), init: init ?? {} });
        return Promise.resolve(new Response(JSON.stringify({ id: 'm1' }), { status: 200 }));
      },
    });
    await mailer.send({ to: 'ana@example.com', ...loginCodeMail('123456') });
    const [request] = requests;
    expect(request?.url).toBe('https://api.resend.com/emails');
    expect(request?.init.method).toBe('POST');
    const headers = request?.init.headers as Record<string, string>;
    expect(headers['authorization']).toBe('Bearer re_secreta');
    expect(headers['user-agent']).toMatch(/^devpod\//);
    expect(headers['idempotency-key']).toMatch(/^[\da-f-]{36}$/);
    expect(JSON.parse(String(request?.init.body))).toEqual({
      from: 'DevPod <devpod@example.com>',
      to: ['ana@example.com'],
      subject: 'Tu código de DevPod: 123456',
      text: loginCodeMail('123456').text,
    });
  });

  it('fails with the status and error name, never the key', async () => {
    const mailer = createResendMailer({
      apiKey: 're_secreta',
      from: 'x@example.com',
      fetch: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({ name: 'validation_error', message: 'domain not verified' }),
            {
              status: 403,
            },
          ),
        ),
    });
    const error = await mailer
      .send({ to: 'a@b.co', subject: 's', text: 't' })
      .catch((e: unknown) => e);
    expect(String(error)).toBe('Error: resend answered 403 validation_error');
    expect(String(error)).not.toContain('re_secreta');
  });
});

describe('/api/users', () => {
  it('an admin invites, lists, changes and removes people', async () => {
    await start();
    const admin = { cookie: await login('jefa@example.com') };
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

    const list = await app.inject({ method: 'GET', url: '/api/users', headers: admin });
    expect(
      list.json<{ email: string; fromEnv: boolean }[]>().map((u) => [u.email, u.fromEnv]),
    ).toEqual([
      ['jefa@example.com', true],
      ['ana@example.com', false],
    ]);

    // Ana logs in, and is a member: she cannot see the people.
    clock += RESEND_AFTER_MS + 1;
    const anaCookie = await login('ana@example.com');
    expect((await me(anaCookie)).json()).toMatchObject({ user: { role: 'member' } });
    const forbidden = await app.inject({
      method: 'GET',
      url: '/api/users',
      headers: { cookie: anaCookie },
    });
    expect(forbidden.statusCode).toBe(403);

    const promote = await app.inject({
      method: 'PATCH',
      url: `/api/users/${ana.id}`,
      headers: admin,
      payload: { role: 'admin' },
    });
    expect(promote.json()).toMatchObject({ role: 'admin' });
    expect((await me(anaCookie)).json()).toMatchObject({ user: { role: 'admin' } });

    const remove = await app.inject({
      method: 'DELETE',
      url: `/api/users/${ana.id}`,
      headers: admin,
    });
    expect(remove.statusCode).toBe(204);
    // Her session ended with her, and no more codes for her.
    expect((await me(anaCookie)).statusCode).toBe(401);
    const before = outbox.length;
    clock += RESEND_AFTER_MS + 1;
    await askCode('ana@example.com');
    expect(outbox).toHaveLength(before);
  });

  it('nobody changes their own access or an admin of ADMIN_EMAILS', async () => {
    await start();
    const admin = { cookie: await login('jefa@example.com') };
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
    const otra = await login('otra@example.com');
    const res = await app.inject({
      method: 'DELETE',
      url: `/api/users/${self}`,
      headers: { cookie: otra },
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
  it('makes the ADMIN_EMAILS admins again on start', () => {
    const store = createUserStore(db);
    const jefa = store.add('jefa@example.com', 'member');
    createUserStore(db, ['JEFA@example.com']);
    expect(store.get(jefa.id)?.role).toBe('admin');
    app = buildApp({
      auth: createAuth({
        users: store,
        password: createPasswordAuth({ db, password: PASSWORD, masterKey: randomBytes(32) }),
      }),
      projects,
    });
  });
});
