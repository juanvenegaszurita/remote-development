import Fastify, { type FastifyInstance } from 'fastify';
import type { ProjectService } from './projects/service.js';
import { registerProjectRoutes } from './routes/projects.js';

export interface AppDeps {
  projects: ProjectService;
  logger?: boolean;
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({
    logger: deps.logger ? { redact: ['req.headers.authorization', 'req.headers.cookie'] } : false,
    bodyLimit: 64 * 1024,
  });

  app.get('/api/health', async () => ({ status: 'ok' }));
  registerProjectRoutes(app, deps.projects);

  app.setErrorHandler((error, request, reply) => {
    const statusCode =
      typeof error === 'object' && error !== null && 'statusCode' in error
        ? error.statusCode
        : undefined;
    const status = typeof statusCode === 'number' ? statusCode : 500;
    if (status >= 500) request.log.error({ err: error }, 'request failed');
    // Never echo internal messages: they may contain paths or command output.
    return reply
      .code(status)
      .send(
        status >= 500
          ? { error: 'internal_error', message: 'Error interno del servidor' }
          : { error: 'bad_request', message: 'Solicitud inválida' },
      );
  });

  return app;
}
