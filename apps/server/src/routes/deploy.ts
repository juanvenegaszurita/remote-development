import type { FastifyInstance } from 'fastify';
import { DeployError, type DeployService } from '../deploy/status.js';

export function registerDeployRoutes(app: FastifyInstance, deploy: DeployService): void {
  // Coolify errors come back as state "unknown" with a message, not as HTTP errors.
  // ?repo=<id>: the app of that repo of the workspace (F5); without it, the principal's.
  app.get<{ Params: { id: string }; Querystring: { repo?: unknown } }>(
    '/api/projects/:id/deploy',
    async (request, reply) => {
      const { repo } = request.query;
      if (repo !== undefined && (typeof repo !== 'string' || !/^[\w-]{1,64}$/.test(repo))) {
        return reply.code(400).send({ error: 'invalid_input', message: 'Repo inválido.' });
      }
      try {
        return await deploy.get(request.params.id, repo);
      } catch (error) {
        if (error instanceof DeployError) {
          return reply.code(404).send({ error: error.code, message: 'No existe ese proyecto.' });
        }
        throw error;
      }
    },
  );
}
