import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { PathError } from '../projects/paths.js';
import { ChangesError, type ChangesErrorCode, type ProjectChanges } from '../projects/changes.js';

// User-facing texts in Spanish; codes stay in English.
export const changesErrorMessages: Record<ChangesErrorCode, [number, string]> = {
  project_not_found: [404, 'No existe ese proyecto.'],
  project_not_ready: [409, 'El proyecto todavía no está listo.'],
  file_not_changed: [404, 'Ese archivo no tiene cambios.'],
  base_missing: [
    409,
    'No se encontró el último commit publicado en la carpeta del proyecto (¿se reescribió el historial?).',
  ],
};

export function sendChangesError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof ChangesError) {
    const [status, message] = changesErrorMessages[error.code];
    return reply.code(status).send({ error: error.code, message });
  }
  if (error instanceof PathError) {
    return reply.code(400).send({ error: 'invalid_path', message: 'Ruta de archivo inválida.' });
  }
  throw error;
}

const fileQuery = z.object({ path: z.string().min(1).max(4096) });

export function registerChangesRoutes(app: FastifyInstance, changes: ProjectChanges): void {
  app.get<{ Params: { id: string } }>('/api/projects/:id/diff', async (request, reply) => {
    try {
      return await changes.summary(request.params.id);
    } catch (error) {
      return sendChangesError(reply, error);
    }
  });

  app.get<{ Params: { id: string } }>('/api/projects/:id/diff/file', async (request, reply) => {
    const query = fileQuery.safeParse(request.query);
    if (!query.success) {
      return reply.code(400).send({ error: 'invalid_path', message: 'Falta la ruta del archivo.' });
    }
    try {
      return await changes.file(request.params.id, query.data.path);
    } catch (error) {
      return sendChangesError(reply, error);
    }
  });
}
