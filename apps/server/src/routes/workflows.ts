import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  approveWorkflowInputSchema,
  reviseWorkflowInputSchema,
  runWorkflowInputSchema,
  startWorkflowInputSchema,
} from '@devpod/shared';
import { SessionError } from '../agent/sessions.js';
import { PathError } from '../projects/paths.js';
import { WorkflowError, type WorkflowEngine, type WorkflowErrorCode } from '../workflows/engine.js';

// User-facing texts in Spanish; codes stay in English.
const messages: Record<Exclude<WorkflowErrorCode, 'invalid_config'>, [number, string]> = {
  project_not_found: [404, 'No existe ese proyecto.'],
  project_not_ready: [409, 'El proyecto todavía no está listo.'],
  not_spec_project: [
    409,
    'Este proyecto es de chat libre. Cámbialo a Spec-Driven para usar fases.',
  ],
  workflow_not_found: [404, 'No existe esa feature.'],
  workflow_active: [
    409,
    'Ya hay una feature en curso en este proyecto. Termínala o descártala antes de empezar otra.',
  ],
  workflow_running: [409, 'Claude está trabajando en esta fase. Espera a que termine.'],
  invalid_state: [409, 'Esa acción no corresponde al estado de la fase.'],
  phase_not_optional: [409, 'Esta fase no es opcional: no se puede omitir.'],
  no_artifact: [404, 'Esta fase no produce un archivo; su resultado está en el chat.'],
  artifact_missing: [404, 'El archivo de esta fase todavía no existe.'],
  task_not_found: [404, 'No existe esa tarea en el archivo de tareas.'],
  no_pending_tasks: [409, 'No quedan tareas pendientes.'],
};

function sendError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof WorkflowError) {
    if (error.code === 'invalid_config') {
      // Its message is already in Spanish and says what is wrong with the file.
      return reply.code(422).send({ error: error.code, message: error.message });
    }
    const [status, message] = messages[error.code];
    return reply.code(status).send({ error: error.code, message });
  }
  if (error instanceof SessionError) {
    return reply.code(409).send({ error: error.code, message: 'El proyecto no está listo.' });
  }
  if (error instanceof PathError) {
    return reply
      .code(400)
      .send({ error: 'invalid_path', message: 'El archivo de la fase está fuera del proyecto.' });
  }
  if (error instanceof z.ZodError) {
    return reply.code(400).send({
      error: 'invalid_input',
      message: error.issues[0]?.message ?? 'Datos inválidos',
    });
  }
  throw error;
}

const PHASE_ID = /^[a-z][a-z0-9-]{0,39}$/;

type IdParams = { Params: { id: string } };

export function registerWorkflowRoutes(app: FastifyInstance, engine: WorkflowEngine): void {
  app.post<IdParams>('/api/projects/:id/workflows', async (request, reply) => {
    try {
      const { description } = startWorkflowInputSchema.parse(request.body ?? {});
      return reply.code(201).send(await engine.start(request.params.id, description));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.get<IdParams>('/api/projects/:id/workflows', async (request, reply) => {
    try {
      return await engine.listForProject(request.params.id);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.get<IdParams>('/api/workflows/:id', async (request, reply) => {
    const run = await engine.get(request.params.id);
    if (!run) return sendError(reply, new WorkflowError('workflow_not_found', 'not found'));
    return run;
  });

  app.post<IdParams>('/api/workflows/:id/run', async (request, reply) => {
    try {
      const { taskId } = runWorkflowInputSchema.parse(request.body ?? {});
      return await engine.run(request.params.id, { taskId });
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post<IdParams>('/api/workflows/:id/approve', async (request, reply) => {
    try {
      const { skip } = approveWorkflowInputSchema.parse(request.body ?? {});
      return await engine.approve(request.params.id, { skip });
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post<IdParams>('/api/workflows/:id/revise', async (request, reply) => {
    try {
      const { comments } = reviseWorkflowInputSchema.parse(request.body ?? {});
      return await engine.revise(request.params.id, comments);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // The file a phase produced: :phase is its id, or "current".
  app.get<{ Params: { id: string; phase: string } }>(
    '/api/workflows/:id/artifacts/:phase',
    async (request, reply) => {
      try {
        const phase = request.params.phase;
        if (phase !== 'current' && !PHASE_ID.test(phase)) {
          return reply.code(400).send({ error: 'invalid_input', message: 'Fase inválida' });
        }
        return await engine.artifact(request.params.id, phase === 'current' ? undefined : phase);
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.delete<IdParams>('/api/workflows/:id', async (request, reply) => {
    try {
      engine.remove(request.params.id);
      return reply.code(204).send();
    } catch (error) {
      return sendError(reply, error);
    }
  });
}
