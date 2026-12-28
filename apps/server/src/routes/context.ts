import type { FastifyInstance, FastifyReply } from 'fastify';
import { AI_CONTEXT_MAX, aiContextInputSchema } from '@devpod/shared';
import { ContextError, type ContextErrorCode, type ProjectContext } from '../projects/context.js';

const messages: Record<ContextErrorCode, [number, string]> = {
  project_not_found: [404, 'No existe ese proyecto.'],
  project_not_ready: [409, 'El proyecto todavía no está listo.'],
  too_long: [
    400,
    `El contexto puede tener hasta ${AI_CONTEXT_MAX.toLocaleString('es')} caracteres.`,
  ],
  busy: [409, 'Ya se está generando una propuesta para este proyecto.'],
  proposal_failed: [
    502,
    'Claude no pudo proponer el contexto. Inténtalo de nuevo, o escríbelo a mano.',
  ],
};

function send(reply: FastifyReply, error: unknown): FastifyReply {
  if (!(error instanceof ContextError)) throw error;
  const [status, message] = messages[error.code];
  return reply.code(status).send({ error: error.code, message });
}

/**
 * The context of a project for the AIs (F39). Anyone with the project reads it; changing it, or
 * asking for a draft, is for the owner and the admins (the policy).
 */
export function registerContextRoutes(app: FastifyInstance, context: ProjectContext): void {
  type Id = { Params: { id: string } };

  app.get<Id>('/api/projects/:id/context', async (request, reply) => {
    try {
      return context.get(request.params.id);
    } catch (error) {
      return send(reply, error);
    }
  });

  app.put<Id>('/api/projects/:id/context', async (request, reply) => {
    const body = aiContextInputSchema.safeParse(request.body);
    if (!body.success) {
      const [, message] = messages.too_long;
      return reply.code(400).send({ error: 'too_long', message });
    }
    try {
      return await context.set(request.params.id, body.data.text);
    } catch (error) {
      return send(reply, error);
    }
  });

  app.post<Id>('/api/projects/:id/context/proposal', async (request, reply) => {
    try {
      return { text: await context.propose(request.params.id) };
    } catch (error) {
      return send(reply, error);
    }
  });
}
