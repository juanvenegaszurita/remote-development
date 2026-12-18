import type { FastifyInstance, FastifyReply } from 'fastify';
import { claudeLoginCodeInputSchema, type ClaudeSession } from '@devpod/shared';
import type { ClaudeAuth } from '../claude/auth.js';
import { LoginError, type ClaudeLogin } from '../claude/login.js';

export interface ClaudeRoutesDeps {
  login: ClaudeLogin;
  auth: ClaudeAuth;
}

const MESSAGES = {
  login_in_progress: 'Ya hay un inicio de sesión en curso. Cancélalo o termínalo.',
  not_waiting_for_code: 'No hay un inicio de sesión esperando el código. Empieza de nuevo.',
  invalid_code: 'Pega el código tal como lo muestra Claude.',
} as const;

/**
 * Sign in with Claude from the app (F19). Admin only (see ROUTE_POLICIES): the token is the
 * subscription of the whole pod. None of these answers carries the token or what the CLI
 * printed; the page only learns the authorization link and the state.
 */
export function registerClaudeRoutes(app: FastifyInstance, deps: ClaudeRoutesDeps): void {
  const session = (): ClaudeSession => {
    const info = deps.auth.info();
    return {
      token: { source: info.source, expiresAt: info.expiresAt ?? null },
      login: deps.login.state(),
    };
  };

  const guard = (error: unknown, reply: FastifyReply) => {
    if (error instanceof LoginError) {
      const status = error.code === 'invalid_code' ? 400 : 409;
      return reply.code(status).send({ error: error.code, message: MESSAGES[error.code] });
    }
    throw error;
  };

  app.get('/api/claude/session', async (): Promise<ClaudeSession> => session());

  app.post('/api/claude/login', async (_request, reply) => {
    try {
      deps.login.start();
      return reply.code(202).send(session());
    } catch (error) {
      return guard(error, reply);
    }
  });

  app.post('/api/claude/login/code', async (request, reply) => {
    const body = claudeLoginCodeInputSchema.safeParse(request.body);
    if (!body.success) {
      return reply
        .code(400)
        .send({ error: 'invalid_code', message: MESSAGES.invalid_code, field: 'code' });
    }
    try {
      deps.login.submit(body.data.code);
      return reply.send(session());
    } catch (error) {
      return guard(error, reply);
    }
  });

  app.delete('/api/claude/login', async (): Promise<ClaudeSession> => {
    deps.login.cancel();
    return session();
  });

  /** Forgets the token saved by a sign-in; the pod's variable, if any, is used again. */
  app.delete('/api/claude/token', async (_request, reply) => {
    if (deps.login.state().status === 'verifying') {
      return reply.code(409).send({
        error: 'login_in_progress',
        message: MESSAGES.login_in_progress,
      });
    }
    deps.auth.clear();
    return reply.send(session());
  });
}
