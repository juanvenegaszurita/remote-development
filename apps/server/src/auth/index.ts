import type { IncomingHttpHeaders } from 'node:http';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  emailCodeRequestSchema,
  emailLoginSchema,
  OWNER_USER_ID,
  type AuthMode,
  type CurrentUser,
} from '@devpod/shared';
import { CF_ACCESS_HEADER, type CloudflareAccess } from './cloudflare.js';
import type { EmailLogin } from './emailCode.js';
import { LoginLimiter, type PasswordAuth, type SessionStore } from './password.js';
import type { UserStore } from './users.js';

export type { AuthMode };

export const SESSION_COOKIE = 'devpod_session';

export interface Auth {
  readonly modes: readonly AuthMode[];
  readonly password: PasswordAuth | null;
  readonly email: { login: EmailLogin; sessions: SessionStore } | null;
  readonly users: UserStore;
  /** Only the Cloudflare gate (the login routes are behind it, without a session). */
  gate(headers: IncomingHttpHeaders): Promise<boolean>;
  /** The user of a request: every layer that is on must pass. Null without access. */
  authenticate(headers: IncomingHttpHeaders): Promise<CurrentUser | null>;
  /** Ends the session of a cookie token, whatever its method. */
  logout(token: string): void;
  /** Called after a logout or a change of users: long-lived connections re-check their access. */
  onRevoke(listener: () => void): () => void;
  /** Announces a logout to every onRevoke listener. */
  revoked(): void;
}

export function createAuth(layers: {
  users: UserStore;
  password?: PasswordAuth | undefined;
  email?: { login: EmailLogin; sessions: SessionStore } | undefined;
  cloudflare?: CloudflareAccess | undefined;
}): Auth {
  const { users, password, email, cloudflare } = layers;
  if (!password && !email && !cloudflare) throw new Error('at least one access layer is required');
  const modes: AuthMode[] = [];
  if (password) modes.push('password');
  if (email) modes.push('email');
  if (cloudflare) modes.push('cloudflare');
  const stores = [password?.sessions, email?.sessions].filter(
    (store): store is SessionStore => store !== undefined,
  );
  const revokeListeners = new Set<() => void>();
  async function gate(headers: IncomingHttpHeaders): Promise<boolean> {
    if (!cloudflare) return true;
    const assertion = headers[CF_ACCESS_HEADER];
    return typeof assertion === 'string' && (await cloudflare.verify(assertion));
  }
  return {
    modes,
    users,
    password: password ?? null,
    email: email ?? null,
    onRevoke(listener) {
      revokeListeners.add(listener);
      return () => revokeListeners.delete(listener);
    },
    revoked() {
      for (const listener of revokeListeners) listener();
    },
    gate,
    async authenticate(headers) {
      if (!(await gate(headers))) return null;
      // A Cloudflare-only pod has one person: the owner.
      if (stores.length === 0) return users.get(OWNER_USER_ID) ?? null;
      const token = readCookie(headers.cookie, SESSION_COOKIE);
      if (token === undefined) return null;
      for (const store of stores) {
        const id = store.userOf(token);
        if (id !== null) return users.get(id) ?? null;
      }
      return null;
    },
    logout(token) {
      for (const store of stores) store.logout(token);
    },
  };
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

/**
 * False when a browser sends the request from another site. Requests without Origin
 * (curl, same-origin GET) pass; their access is still checked.
 */
export function sameOrigin(headers: IncomingHttpHeaders): boolean {
  const origin = headers.origin;
  if (origin === undefined) return true;
  try {
    return new URL(origin).host === headers.host;
  } catch {
    return false;
  }
}

const sessionCookie = (token: string, maxAgeSeconds: number) =>
  `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAgeSeconds}`;

const loginSchema = z.object({ password: z.string().max(1024) });

declare module 'fastify' {
  interface FastifyContextConfig {
    /**
     * Served without the access check. Only for routes with no data in them: the Docker
     * healthcheck and the PWA's static files.
     */
    public?: boolean;
  }
  interface FastifyRequest {
    /** Who made the request; null only on public routes and the login routes. */
    user: CurrentUser | null;
  }
}

/** The user of a request that passed the access check. */
export function currentUser(request: FastifyRequest): CurrentUser {
  if (request.user === null) throw new Error('route without an access check');
  return request.user;
}

/** 403 for anyone but an admin; true if the reply was sent. */
export function denyUnlessAdmin(request: FastifyRequest, reply: FastifyReply): boolean {
  if (currentUser(request).role === 'admin') return false;
  void reply
    .code(403)
    .send({ error: 'admin_only', message: 'Solo un administrador puede hacer esto.' });
  return true;
}

const LOGIN_ROUTE = '/api/auth/login';
const EMAIL_CODE_ROUTE = '/api/auth/email/code';
const EMAIL_LOGIN_ROUTE = '/api/auth/email/login';
/** Behind the Cloudflare gate, without a session. */
const LOGIN_ROUTES = new Set([LOGIN_ROUTE, EMAIL_CODE_ROUTE, EMAIL_LOGIN_ROUTE]);

export function registerAuth(
  app: FastifyInstance,
  auth: Auth,
  limiter: LoginLimiter = new LoginLimiter(),
  /** Codes asked for, per client: each one may send an email. */
  codeLimiter: LoginLimiter = new LoginLimiter(5, 15 * 60 * 1000),
): void {
  const unauthorized = { error: 'unauthorized', message: 'Inicia sesión.', modes: auth.modes };

  app.decorateRequest('user', null);
  app.addHook('onRequest', async (request, reply) => {
    if (request.method !== 'GET' && request.method !== 'HEAD' && !sameOrigin(request.headers)) {
      return reply.code(403).send({ error: 'forbidden_origin', message: 'Origen no permitido.' });
    }
    // Decided by the matched route, not the raw URL: "/api/health/../x" cannot pass as public.
    if (request.routeOptions.config.public === true) return;
    const route = request.routeOptions.url;
    if (route !== undefined && LOGIN_ROUTES.has(route)) {
      if (!(await auth.gate(request.headers))) return reply.code(401).send(unauthorized);
      return;
    }
    const user = await auth.authenticate(request.headers);
    if (!user) return reply.code(401).send(unauthorized);
    request.user = user;
  });

  app.get('/api/auth/me', async (request) => ({
    authenticated: true,
    modes: auth.modes,
    user: currentUser(request),
  }));

  app.post('/api/auth/logout', async (request, reply) => {
    const token = readCookie(request.headers.cookie, SESSION_COOKIE);
    if (token !== undefined) {
      auth.logout(token);
      auth.revoked();
    }
    return reply.code(204).header('set-cookie', sessionCookie('', 0)).send();
  });

  const sessionHeader = (session: { token: string; expiresAt: Date }) =>
    sessionCookie(session.token, Math.round((session.expiresAt.getTime() - Date.now()) / 1000));

  const password = auth.password;
  if (password) {
    app.post(LOGIN_ROUTE, async (request, reply) => {
      const wait = limiter.retryAfterMs(request.ip);
      if (wait > 0) {
        return reply
          .code(429)
          .header('retry-after', String(Math.ceil(wait / 1000)))
          .send({
            error: 'too_many_attempts',
            message: 'Demasiados intentos. Espera unos minutos.',
          });
      }
      const input = loginSchema.safeParse(request.body);
      const session = input.success ? password.login(input.data.password) : null;
      if (!session) {
        limiter.fail(request.ip);
        return reply
          .code(401)
          .send({ error: 'invalid_password', message: 'Contraseña incorrecta.' });
      }
      limiter.reset(request.ip);
      return reply.code(204).header('set-cookie', sessionHeader(session)).send();
    });
  }

  const email = auth.email;
  if (email) {
    const tooMany = (reply: FastifyReply, wait: number) =>
      reply
        .code(429)
        .header('retry-after', String(Math.ceil(wait / 1000)))
        .send({ error: 'too_many_attempts', message: 'Demasiados intentos. Espera unos minutos.' });

    app.post(EMAIL_CODE_ROUTE, async (request, reply) => {
      const wait = codeLimiter.retryAfterMs(request.ip);
      if (wait > 0) return tooMany(reply, wait);
      const input = emailCodeRequestSchema.safeParse(request.body ?? {});
      if (!input.success) {
        return reply.code(400).send({
          error: 'invalid_input',
          message: input.error.issues[0]?.message ?? 'Escribe un correo válido.',
        });
      }
      codeLimiter.fail(request.ip);
      // The same answer for an email nobody invited.
      email.login.request(input.data.email);
      return reply.code(204).send();
    });

    app.post(EMAIL_LOGIN_ROUTE, async (request, reply) => {
      const wait = limiter.retryAfterMs(request.ip);
      if (wait > 0) return tooMany(reply, wait);
      const input = emailLoginSchema.safeParse(request.body ?? {});
      const user = input.success ? email.login.verify(input.data.email, input.data.code) : null;
      if (!user) {
        limiter.fail(request.ip);
        return reply
          .code(401)
          .send({ error: 'invalid_code', message: 'El código no es válido o ya venció.' });
      }
      limiter.reset(request.ip);
      return reply
        .code(204)
        .header('set-cookie', sessionHeader(email.sessions.create(user.id)))
        .send();
    });
  }
}
