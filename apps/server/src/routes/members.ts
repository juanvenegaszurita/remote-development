import type { FastifyInstance } from 'fastify';
import { addMemberInputSchema } from '@devpod/shared';
import { MemberError, type MemberErrorCode, type ProjectAccess } from '../auth/access.js';
import type { Auth } from '../auth/index.js';

const messages: Record<MemberErrorCode, [number, string]> = {
  user_not_found: [
    404,
    'Ese correo no tiene acceso a DevPod. Pídele a un administrador que lo invite primero.',
  ],
  already_member: [409, 'Esa persona ya tiene acceso al proyecto.'],
  not_member: [404, 'Esa persona no tiene el proyecto compartido.'],
};

/**
 * Who a project is shared with (F11-02). Anyone with access sees the list; the owner or an
 * admin changes it (ROUTE_POLICIES).
 */
export function registerMemberRoutes(
  app: FastifyInstance,
  access: ProjectAccess,
  auth: Auth,
): void {
  app.get<{ Params: { id: string } }>('/api/projects/:id/members', async (request) =>
    access.members(request.params.id),
  );

  app.post<{ Params: { id: string } }>('/api/projects/:id/members', async (request, reply) => {
    const input = addMemberInputSchema.safeParse(request.body ?? {});
    if (!input.success) {
      return reply.code(400).send({
        error: 'invalid_input',
        message: input.error.issues[0]?.message ?? 'Datos inválidos',
      });
    }
    try {
      return reply.code(201).send(access.addMember(request.params.id, input.data.email));
    } catch (error) {
      if (!(error instanceof MemberError)) throw error;
      const [status, message] = messages[error.code];
      return reply.code(status).send({ error: error.code, message });
    }
  });

  app.delete<{ Params: { id: string; userId: string } }>(
    '/api/projects/:id/members/:userId',
    async (request, reply) => {
      try {
        access.removeMember(request.params.id, request.params.userId);
      } catch (error) {
        if (!(error instanceof MemberError)) throw error;
        const [status, message] = messages[error.code];
        return reply.code(status).send({ error: error.code, message });
      }
      // Their open chats of this project close.
      auth.revoked();
      return reply.code(204).send();
    },
  );
}
