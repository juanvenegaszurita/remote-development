import type { IncomingHttpHeaders } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CF_ACCESS_HEADER, type CloudflareAccess } from './cloudflare.js';
import { LoginLimiter, type PasswordAuth } from './password.js';

export type AuthMode = 'password' | 'cloudflare';

export const SESSION_COOKIE = 'devpod_session';

export interface Auth {
  readonly modes: readonly AuthMode[];
  readonly password: PasswordAuth | null;
  /** Every layer that is on must pass. skipSession: only Cloudflare (for the login route). */
  authenticate(headers: IncomingHttpHeaders, options?: { skipSession?: boolean }): Promise<boolean>;
  /** Called after a logout: long-lived connections re-check their access right away. */
  onRevoke(listener: () => void): () => void;
  /** Announces a logout to every onRevoke listener. */
  revoked(): void;
}

export function createAuth(layers: {
  password?: PasswordAuth | undefined;
  cloudflare?: CloudflareAccess | undefined;
}): Auth {
  const { password, cloudflare } = layers;
  if (!password && !cloudflare) throw new Error('at least one access layer is required');
  const modes: AuthMode[] = [];
  if (password) modes.push('password');
  if (cloudflare) modes.push('cloudflare');
  const revokeListeners = new Set<() => void>();
  return {
    modes,
    onRevoke(listener) {
      revokeListeners.add(listener);
      return () => revokeListeners.delete(listener);
    },
    revoked() {
      for (const listener of revokeListeners) listener();
    },
    password: password ?? null,
    async authenticate(headers, options = {}) {
      if (cloudflare) {
        const assertion = headers[CF_ACCESS_HEADER];
        if (typeof assertion !== 'string' || !(await cloudflare.verify(assertion))) return false;
      }
      if (password && !options.skipSession) {
        const token = readCookie(headers.cookie, SESSION_COOKIE);
        if (token === undefined || !password.verify(token)) return false;
      }
      return true;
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
}

const LOGIN_ROUTE = '/api/auth/login';

export function registerAuth(
  app: FastifyInstance,
  auth: Auth,
  limiter: LoginLimiter = new LoginLimiter(),
): void {
  const unauthorized = { error: 'unauthorized', message: 'Inicia sesión.', modes: auth.modes };

  app.addHook('onRequest', async (request, reply) => {
    if (request.method !== 'GET' && request.method !== 'HEAD' && !sameOrigin(request.headers)) {
      return reply.code(403).send({ error: 'forbidden_origin', message: 'Origen no permitido.' });
    }
    // Decided by the matched route, not the raw URL: "/api/health/../x" cannot pass as public.
    if (request.routeOptions.config.public === true) return;
    const route = request.routeOptions.url;
    const skipSession = route === LOGIN_ROUTE;
    if (!(await auth.authenticate(request.headers, { skipSession }))) {
      return reply.code(401).send(unauthorized);
    }
  });

  app.get('/api/auth/me', async () => ({ authenticated: true, modes: auth.modes }));

  const password = auth.password;
  if (!password) return;

  app.post(LOGIN_ROUTE, async (request, reply) => {
    const wait = limiter.retryAfterMs(request.ip);
    if (wait > 0) {
      return reply
        .code(429)
        .header('retry-after', String(Math.ceil(wait / 1000)))
        .send({ error: 'too_many_attempts', message: 'Demasiados intentos. Espera unos minutos.' });
    }
    const input = loginSchema.safeParse(request.body);
    const session = input.success ? password.login(input.data.password) : null;
    if (!session) {
      limiter.fail(request.ip);
      return reply.code(401).send({ error: 'invalid_password', message: 'Contraseña incorrecta.' });
    }
    limiter.reset(request.ip);
    return reply
      .code(204)
      .header(
        'set-cookie',
        sessionCookie(session.token, Math.round((session.expiresAt.getTime() - Date.now()) / 1000)),
      )
      .send();
  });

  app.post('/api/auth/logout', async (request, reply) => {
    const token = readCookie(request.headers.cookie, SESSION_COOKIE);
    if (token !== undefined) {
      password.logout(token);
      auth.revoked();
    }
    return reply.code(204).header('set-cookie', sessionCookie('', 0)).send();
  });
}
