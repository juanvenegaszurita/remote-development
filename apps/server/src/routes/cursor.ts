import type { FastifyInstance } from 'fastify';
import { cursorKeyInputSchema, type CursorCheck, type CursorSession } from '@devpod/shared';
import type { CursorAuth } from '../cursor/auth.js';

export interface CursorRoutesDeps {
  auth: CursorAuth;
  installed: () => boolean;
  /** Tries a key with the CLI; the answer is only shown to the admin. */
  check: (key: string) => Promise<CursorCheck['check']>;
  /** After the key changed: the providers of the pod are asked again. */
  onChanged?: () => void;
}

/**
 * The Cursor API key of the pod (F22). Admins only (see ROUTE_POLICIES): like the Claude
 * session, it is the account of the whole pod. No answer carries the key.
 */
export function registerCursorRoutes(app: FastifyInstance, deps: CursorRoutesDeps): void {
  const session = (): CursorSession => ({
    installed: deps.installed(),
    key: { source: deps.auth.info().source },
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

  /** Forgets the key saved from the app; the pod's variable, if any, is used again. */
  app.delete('/api/cursor/key', async (): Promise<CursorSession> => {
    deps.auth.clear();
    deps.onChanged?.();
    return session();
  });
}
