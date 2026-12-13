import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { PathError } from '../projects/paths.js';
import { ChangesError, type ChangesErrorCode, type ProjectChanges } from '../projects/changes.js';

// User-facing texts in Spanish; codes stay in English.
export const changesErrorMessages: Record<ChangesErrorCode, [number, string]> = {
  project_not_found: [404, 'No existe ese proyecto.'],
  project_not_ready: [409, 'El proyecto todavía no está listo.'],
  project_busy: [
    409,
    'Claude está trabajando en este proyecto. Espera a que termine el turno (o detenlo).',
  ],
  unsafe_repo: [
    409,
    'La configuración de git del proyecto tiene algo que el servidor no ejecuta (un filtro, o .git no es una carpeta). Revísala antes de seguir.',
  ],
  changed_since_review: [
    409,
    'Los cambios cambiaron desde que los revisaste. Revisa el diff de nuevo.',
  ],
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
const versionBody = z.object({ version: z.string().min(1).max(128) });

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

  app.post<{ Params: { id: string } }>('/api/projects/:id/discard', async (request, reply) => {
    const body = versionBody.safeParse(request.body);
    if (!body.success) {
      return reply
        .code(400)
        .send({ error: 'invalid_input', message: 'Falta la versión de los cambios revisados.' });
    }
    try {
      return await changes.discard(request.params.id, body.data.version);
    } catch (error) {
      return sendChangesError(reply, error);
    }
  });
}
