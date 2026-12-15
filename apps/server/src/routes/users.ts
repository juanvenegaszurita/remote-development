import type { FastifyInstance, FastifyReply } from 'fastify';
import { addUserInputSchema, updateUserInputSchema } from '@devpod/shared';
import { currentUser, denyUnlessAdmin, type Auth } from '../auth/index.js';
import { UserError, type UserErrorCode } from '../auth/users.js';

const messages: Record<UserErrorCode, [number, string]> = {
  user_not_found: [404, 'No existe esa persona.'],
  user_exists: [409, 'Ese correo ya tiene acceso.'],
  too_many_users: [409, 'Se llegó al máximo de personas (100).'],
  user_from_env: [409, 'Es administrador por ADMIN_EMAILS: cámbialo en Coolify.'],
  cannot_change_self: [409, 'No puedes cambiar tu propio acceso.'],
};

function sendUserError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof UserError) {
    const [status, message] = messages[error.code];
    return reply.code(status).send({ error: error.code, message });
  }
  throw error;
}

/** People with access (F11-01): only admins see and change them. */
export function registerUserRoutes(app: FastifyInstance, auth: Auth): void {
  const { users } = auth;

  app.get('/api/users', async (request, reply) => {
    if (denyUnlessAdmin(request, reply)) return reply;
    return users.list();
  });

  app.post('/api/users', async (request, reply) => {
    if (denyUnlessAdmin(request, reply)) return reply;
    const input = addUserInputSchema.safeParse(request.body ?? {});
    if (!input.success) {
      return reply.code(400).send({
        error: 'invalid_input',
        message: input.error.issues[0]?.message ?? 'Datos inválidos',
      });
    }
    try {
      return reply.code(201).send(users.add(input.data.email, input.data.role));
    } catch (error) {
      return sendUserError(reply, error);
    }
  });

  app.patch<{ Params: { id: string } }>('/api/users/:id', async (request, reply) => {
    if (denyUnlessAdmin(request, reply)) return reply;
    const input = updateUserInputSchema.safeParse(request.body ?? {});
    if (!input.success) {
      return reply.code(400).send({ error: 'invalid_input', message: 'Rol inválido' });
    }
    try {
      const user = users.setRole(request.params.id, input.data.role, currentUser(request).id);
      // What it may open changed: open chats check again.
      auth.revoked();
      return user;
    } catch (error) {
      return sendUserError(reply, error);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/users/:id', async (request, reply) => {
    if (denyUnlessAdmin(request, reply)) return reply;
    try {
      users.remove(request.params.id, currentUser(request).id);
      auth.revoked();
      return reply.code(204).send();
    } catch (error) {
      return sendUserError(reply, error);
    }
  });
}
