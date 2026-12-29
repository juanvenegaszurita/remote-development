import type { FastifyInstance } from 'fastify';
import { CoolifyApiError } from '../deploy/coolifyAdmin.js';
import { RollbackError, type Rollback, type RollbackErrorCode } from '../deploy/rollback.js';

const messages: Record<RollbackErrorCode, [number, string]> = {
  publish_not_found: [404, 'No existe esa publicación.'],
  not_deployable: [409, 'Solo se puede desplegar una publicación que subió bien.'],
  invalid_commit: [409, 'Esa publicación no tiene un commit válido.'],
  no_app: [409, 'Este repo no tiene una app de Coolify enlazada.'],
  no_connection: [
    409,
    'Primero conecta Coolify con un token de escritura (un admin lo hace en Configuración → Coolify).',
  ],
};

/** Deploy an earlier published commit in Coolify again (F30). */
export function registerRollbackRoutes(app: FastifyInstance, rollback: Rollback): void {
  app.post<{ Params: { id: string; publishId: string } }>(
    '/api/projects/:id/publishes/:publishId/rollback',
    async (request, reply) => {
      try {
        return await rollback.deploy(request.params.id, request.params.publishId);
      } catch (error) {
        if (error instanceof RollbackError) {
          const [status, message] = messages[error.code];
          return reply.code(status).send({ error: error.code, message });
        }
        if (error instanceof CoolifyApiError) {
          return reply.code(502).send({ error: 'coolify_error', message: error.message });
        }
        throw error;
      }
    },
  );
}
