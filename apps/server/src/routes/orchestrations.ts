import type { FastifyInstance, FastifyReply } from 'fastify';
import { orchestrationInputSchema, startRunInputSchema } from '@devpod/shared';
import type { z } from 'zod';
import {
  OrchestrationError,
  type OrchestrationEngine,
  type OrchestrationErrorCode,
} from '../orchestrations/engine.js';

const messages: Record<OrchestrationErrorCode, [number, string]> = {
  orchestration_not_found: [404, 'No existe esa orquestación.'],
  orchestration_exists: [409, 'Ya hay una orquestación con ese nombre.'],
  invalid_orchestration: [422, 'El diagrama tiene errores.'],
  project_not_found: [404, 'No existe ese proyecto.'],
  project_not_ready: [409, 'El proyecto todavía no está listo.'],
  orchestration_running: [
    409,
    'Ya hay una orquestación corriendo en este proyecto. Espera a que termine o detenla.',
  ],
  run_not_found: [404, 'No existe esa ejecución.'],
};

function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  const first = error.issues[0];
  return reply.code(400).send({
    error: 'invalid_input',
    message: first?.message ?? 'Datos inválidos',
    field: first?.path.join('.'),
  });
}

function sendError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof OrchestrationError) {
    const [status, message] = messages[error.code];
    return reply.code(status).send({
      error: error.code,
      message: error.code === 'invalid_orchestration' ? error.message : message,
      ...(error.code === 'invalid_orchestration' ? { field: 'source', errors: error.errors } : {}),
    });
  }
  throw error;
}

/** Orchestrations of global agents (F10-02). */
export function registerOrchestrationRoutes(
  app: FastifyInstance,
  engine: OrchestrationEngine,
): void {
  app.get('/api/orchestrations', async () => engine.list());

  app.post('/api/orchestrations', async (request, reply) => {
    const input = orchestrationInputSchema.safeParse(request.body ?? {});
    if (!input.success) return invalid(reply, input.error);
    try {
      return reply.code(201).send(engine.create(input.data));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.patch<{ Params: { id: string } }>('/api/orchestrations/:id', async (request, reply) => {
    const input = orchestrationInputSchema.safeParse(request.body ?? {});
    if (!input.success) return invalid(reply, input.error);
    try {
      return engine.update(request.params.id, input.data);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/orchestrations/:id', async (request, reply) => {
    try {
      engine.remove(request.params.id);
      return reply.code(204).send();
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post<{ Params: { id: string; orchestrationId: string } }>(
    '/api/projects/:id/orchestrations/:orchestrationId/run',
    async (request, reply) => {
      const input = startRunInputSchema.safeParse(request.body ?? {});
      if (!input.success) return invalid(reply, input.error);
      try {
        const run = engine.start(
          request.params.id,
          request.params.orchestrationId,
          input.data.task,
        );
        return reply.code(201).send(run);
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.get<{ Params: { id: string } }>('/api/projects/:id/orchestration-runs', async (request) =>
    engine.runs(request.params.id),
  );

  app.post<{ Params: { id: string } }>(
    '/api/orchestration-runs/:id/stop',
    async (request, reply) => {
      try {
        return engine.stop(request.params.id);
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );
}
