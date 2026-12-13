import type { FastifyInstance } from 'fastify';
import { DeployError, type DeployService } from '../deploy/status.js';

export function registerDeployRoutes(app: FastifyInstance, deploy: DeployService): void {
  // Coolify errors come back as state "unknown" with a message, not as HTTP errors.
  app.get<{ Params: { id: string } }>('/api/projects/:id/deploy', async (request, reply) => {
    try {
      return await deploy.get(request.params.id);
    } catch (error) {
      if (error instanceof DeployError) {
        return reply.code(404).send({ error: error.code, message: 'No existe ese proyecto.' });
      }
      throw error;
    }
  });
}
