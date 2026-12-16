import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { FilesError, type FilesErrorCode, type ProjectFiles } from '../projects/files.js';
import { PathError } from '../projects/paths.js';

const messages: Record<FilesErrorCode, [number, string]> = {
  project_not_found: [404, 'No existe ese proyecto.'],
  project_not_ready: [409, 'El proyecto todavía no está listo.'],
  file_not_found: [404, 'Ese archivo o carpeta ya no está en el proyecto.'],
  not_a_folder: [400, 'Esa ruta no es una carpeta.'],
  not_a_file: [400, 'Esa ruta no es un archivo.'],
};

function sendFilesError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof FilesError) {
    const [status, message] = messages[error.code];
    return reply.code(status).send({ error: error.code, message });
  }
  if (error instanceof PathError) {
    return reply.code(400).send({ error: 'invalid_path', message: 'Ruta de archivo inválida.' });
  }
  throw error;
}

const folderQuery = z.object({ path: z.string().max(4096).default('') });
const fileQuery = z.object({ path: z.string().min(1).max(4096) });

/** The project's files, read only (F14). */
export function registerFileRoutes(app: FastifyInstance, files: ProjectFiles): void {
  app.get<{ Params: { id: string } }>('/api/projects/:id/files', async (request, reply) => {
    const query = folderQuery.safeParse(request.query);
    if (!query.success) {
      return reply.code(400).send({ error: 'invalid_path', message: 'Ruta de archivo inválida.' });
    }
    try {
      return await files.list(request.params.id, query.data.path);
    } catch (error) {
      return sendFilesError(reply, error);
    }
  });

  app.get<{ Params: { id: string } }>('/api/projects/:id/files/content', async (request, reply) => {
    const query = fileQuery.safeParse(request.query);
    if (!query.success) {
      return reply.code(400).send({ error: 'invalid_path', message: 'Falta la ruta del archivo.' });
    }
    try {
      return await files.read(request.params.id, query.data.path);
    } catch (error) {
      return sendFilesError(reply, error);
    }
  });
}
