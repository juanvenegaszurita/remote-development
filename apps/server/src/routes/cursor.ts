import type { FastifyInstance } from 'fastify';
import { cursorKeyInputSchema, type CursorCheck, type CursorSession } from '@devpod/shared';
import type { CursorAuth } from '../cursor/auth.js';
import { CursorLoginError, type CursorLogin } from '../cursor/login.js';

export interface CursorRoutesDeps {
  auth: CursorAuth;
  /** Sign in with the account, without a key (F23). */
  login: CursorLogin;
  installed: () => boolean;
  /** Tries a key with the CLI; the answer is only shown to the admin. */
  check: (key: string) => Promise<CursorCheck['check']>;
  /** After the key changed: the providers of the pod are asked again. */
  onChanged?: () => void;
}

const LOGIN_MESSAGES = {
  login_in_progress: 'Ya hay un inicio de sesión en curso. Cancélalo o termínalo.',
  not_installed:
    'Cursor no está instalado en el pod: hay que construir la imagen con INSTALL_CURSOR=1.',
} as const;

/**
 * The Cursor account and API key of the pod (F22, F23). Admins only (see ROUTE_POLICIES): like the Claude
 * session, it is the account of the whole pod. No answer carries the key.
 */
export function registerCursorRoutes(app: FastifyInstance, deps: CursorRoutesDeps): void {
  const session = (): CursorSession => ({
    installed: deps.installed(),
    key: { source: deps.auth.info().source },
    signedIn: deps.auth.signedIn(),
    login: deps.login.state(),
  });

  app.get('/api/cursor/session', async (): Promise<CursorSession> => session());

  app.put('/api/cursor/key', async (request, reply) => {
    const body = cursorKeyInputSchema.safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({
        error: 'invalid_key',
        message: body.error.issues[0]?.message ?? 'Pega la API key de Cursor.',
        field: 'key',
      });
    }
    if (/\s/.test(body.data.key)) {
      return reply.code(400).send({
        error: 'invalid_key',
        message: 'La API key no lleva espacios. Cópiala completa.',
        field: 'key',
      });
    }
    // Kept first, tried after: the CLI could not be checked, so a doubtful answer only warns.
    deps.auth.save(body.data.key);
    deps.onChanged?.();
    const check = await deps.check(body.data.key);
    return reply.send({ session: session(), check } satisfies CursorCheck);
  });

  app.post('/api/cursor/login', async (_request, reply) => {
    try {
      deps.login.start();
      return reply.code(202).send(session());
    } catch (error) {
      if (error instanceof CursorLoginError) {
        return reply.code(409).send({ error: error.code, message: LOGIN_MESSAGES[error.code] });
      }
      throw error;
    }
  });

  app.delete('/api/cursor/login', async (): Promise<CursorSession> => {
    deps.login.cancel();
    return session();
  });

  /** Signs out of the account: its sign-in is forgotten. The API key, if any, is not touched. */
  app.delete('/api/cursor/account', async (_request, reply) => {
    if (
      deps.login.state().status === 'starting' ||
      deps.login.state().status === 'awaiting_approval'
    ) {
      return reply.code(409).send({
        error: 'login_in_progress',
        message: LOGIN_MESSAGES.login_in_progress,
      });
    }
    await deps.login.signOut();
    deps.onChanged?.();
    return reply.send(session());
  });

  /** Forgets the key saved from the app; the pod's variable, if any, is used again. */
  app.delete('/api/cursor/key', async (): Promise<CursorSession> => {
    deps.auth.clear();
    deps.onChanged?.();
    return session();
  });
}
