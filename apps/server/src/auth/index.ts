import type { IncomingHttpHeaders } from 'node:http';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { OWNER_USER_ID, type AuthMode, type CurrentUser, type LoginError } from '@devpod/shared';
import { CF_ACCESS_HEADER, type CloudflareAccess } from './cloudflare.js';
import { GoogleLoginError, PENDING_TTL_MS, type GoogleLogin } from './google.js';
import { LoginLimiter, type PasswordAuth, type SessionStore } from './password.js';
import type { UserStore } from './users.js';

export type { AuthMode };

export const SESSION_COOKIE = 'devpod_session';
/** Ties the return from Google to the browser that started the login. */
export const OAUTH_COOKIE = 'devpod_oauth';

export interface Auth {
  readonly modes: readonly AuthMode[];
  readonly password: PasswordAuth | null;
  readonly google: { login: GoogleLogin; sessions: SessionStore } | null;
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
  google?: { login: GoogleLogin; sessions: SessionStore } | undefined;
  cloudflare?: CloudflareAccess | undefined;
}): Auth {
  const { users, password, google, cloudflare } = layers;
  if (!password && !google && !cloudflare) throw new Error('at least one access layer is required');
  const modes: AuthMode[] = [];
  if (password) modes.push('password');
  if (google) modes.push('google');
  if (cloudflare) modes.push('cloudflare');
  const stores = [password?.sessions, google?.sessions].filter(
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
    google: google ?? null,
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

// Lax: the return from Google is a navigation from another site, and Strict would hide it.
const oauthCookie = (value: string, maxAgeSeconds: number) =>
  `${OAUTH_COOKIE}=${value}; Path=/api/auth/google; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`;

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
const GOOGLE_ROUTE = '/api/auth/google';
const GOOGLE_CALLBACK = '/api/auth/google/callback';
/** Behind the Cloudflare gate, without a session. */
const LOGIN_ROUTES = new Set([LOGIN_ROUTE, GOOGLE_ROUTE, GOOGLE_CALLBACK]);

export function registerAuth(
  app: FastifyInstance,
  auth: Auth,
  limiter: LoginLimiter = new LoginLimiter(),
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

  const google = auth.google;
  if (google) {
    const back = (reply: FastifyReply, error: LoginError) =>
      reply
        .code(302)
        .header('set-cookie', oauthCookie('', 0))
        .header('location', `/?login_error=${error}`)
        .send();

    app.get(GOOGLE_ROUTE, async (request, reply) => {
      if (limiter.retryAfterMs(request.ip) > 0) return back(reply, 'too_many');
      const { url, binding } = google.login.start();
      return reply
        .code(302)
        .header('set-cookie', oauthCookie(binding, Math.round(PENDING_TTL_MS / 1000)))
        .header('location', url)
        .send();
    });

    app.get(GOOGLE_CALLBACK, async (request, reply) => {
      if (limiter.retryAfterMs(request.ip) > 0) return back(reply, 'too_many');
      const query = (request.query ?? {}) as Record<string, unknown>;
      let user: CurrentUser | null;
      try {
        const identity = await google.login.finish(
          query,
          readCookie(request.headers.cookie, OAUTH_COOKIE),
        );
        user = auth.users.googleLogin(identity);
      } catch (error) {
        if (!(error instanceof GoogleLoginError)) throw error;
        request.log.warn({ reason: error.message }, 'google login failed');
        if (error.code === 'failed') limiter.fail(request.ip);
        return back(reply, error.code);
      }
      if (!user) {
        limiter.fail(request.ip);
        return back(reply, 'not_invited');
      }
      limiter.reset(request.ip);
      return reply
        .code(302)
        .header('set-cookie', [oauthCookie('', 0), sessionHeader(google.sessions.create(user.id))])
        .header('location', '/')
        .send();
    });
  }
}
