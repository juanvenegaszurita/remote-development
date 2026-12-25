import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  createEntryInputSchema,
  FILE_EDIT_LIMIT,
  renameEntryInputSchema,
  writeFileInputSchema,
} from '@devpod/shared';
import { FilesError, type FilesErrorCode, type ProjectFiles } from '../projects/files.js';
import { PathError } from '../projects/paths.js';

const messages: Record<FilesErrorCode, [number, string]> = {
  project_not_found: [404, 'No existe ese proyecto.'],
  project_not_ready: [409, 'El proyecto todavía no está listo.'],
  file_not_found: [404, 'Ese archivo o carpeta ya no está en el proyecto.'],
  not_a_folder: [400, 'Esa ruta no es una carpeta.'],
  not_a_file: [400, 'Esa ruta no es un archivo.'],
  project_busy: [409, 'Claude está trabajando en este proyecto. Guarda cuando termine.'],
  file_changed: [409, 'El archivo cambió en el proyecto desde que lo abriste.'],
  too_large: [413, 'El archivo es demasiado grande para editarlo aquí (máximo 512 KB).'],
  not_editable: [400, 'Este archivo no se puede editar aquí (no es texto UTF-8 completo).'],
  invalid_content: [400, 'El texto tiene caracteres que no se pueden guardar (NUL).'],
  already_exists: [409, 'Ya existe un archivo o carpeta con ese nombre.'],
  protected: [
    400,
    'Esa carpeta es parte del proyecto (la de un repo, specs o graphify-out) y no se puede crear, mover ni borrar aquí.',
  ],
  invalid_name: [
    400,
    'Ese nombre no sirve: no puede estar vacío, ser .git ni llevar «..», «\\» o caracteres de control.',
  ],
  invalid_move: [400, 'No se puede mover algo a sí mismo ni dentro de sí mismo.'],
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

/**
 * Content-Disposition of a download: the name as an attachment, with an ASCII fallback and the
 * real name encoded (RFC 6266), so a name with quotes, accents or line breaks cannot change the
 * header.
 */
export function attachment(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\%;]/g, '_');
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

const folderQuery = z.object({ path: z.string().max(4096).default('') });
const fileQuery = z.object({ path: z.string().min(1).max(4096) });

/** The project's files, read only (F14), and the download of one file (F25). */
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

  /**
   * One file, as it is, to save it (F25). Always `application/octet-stream` as an attachment: a
   * file of the project is never served as a page of this app, whatever its extension says.
   */
  app.get<{ Params: { id: string } }>(
    '/api/projects/:id/files/download',
    async (request, reply) => {
      const query = fileQuery.safeParse(request.query);
      if (!query.success) {
        return reply
          .code(400)
          .send({ error: 'invalid_path', message: 'Falta la ruta del archivo.' });
      }
      try {
        const file = await files.download(request.params.id, query.data.path);
        return reply
          .header('content-type', 'application/octet-stream')
          .header('content-length', file.size)
          .header('content-disposition', attachment(file.name))
          .header('cache-control', 'private, no-store')
          .send(file.stream);
      } catch (error) {
        return sendFilesError(reply, error);
      }
    },
  );

  /** Creates an empty file or a folder (F28). */
  app.post<{ Params: { id: string } }>('/api/projects/:id/files', async (request, reply) => {
    const body = createEntryInputSchema.safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({ error: 'invalid_body', message: 'Faltan datos para crear.' });
    }
    try {
      const path = await files.create(request.params.id, body.data.path, body.data.type);
      return reply.code(201).send({ path, type: body.data.type });
    } catch (error) {
      return sendFilesError(reply, error);
    }
  });

  /** Renames or moves a file or folder (F28). */
  app.patch<{ Params: { id: string } }>('/api/projects/:id/files', async (request, reply) => {
    const body = renameEntryInputSchema.safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({ error: 'invalid_body', message: 'Faltan datos para mover.' });
    }
    try {
      return { path: await files.rename(request.params.id, body.data.path, body.data.to) };
    } catch (error) {
      return sendFilesError(reply, error);
    }
  });

  /** Deletes a file, a link or a folder with what is inside (F28). */
  app.delete<{ Params: { id: string } }>('/api/projects/:id/files', async (request, reply) => {
    const query = fileQuery.safeParse(request.query);
    if (!query.success) {
      return reply.code(400).send({ error: 'invalid_path', message: 'Falta la ruta del archivo.' });
    }
    try {
      await files.remove(request.params.id, query.data.path);
      return { path: query.data.path };
    } catch (error) {
      return sendFilesError(reply, error);
    }
  });

  /** Saves the text of an existing file (F26). The body may be as large as the file limit. */
  app.put<{ Params: { id: string } }>(
    '/api/projects/:id/files/content',
    { bodyLimit: 2 * FILE_EDIT_LIMIT + 4096 },
    async (request, reply) => {
      const body = writeFileInputSchema.safeParse(request.body);
      if (!body.success) {
        return reply
          .code(400)
          .send({ error: 'invalid_body', message: 'Faltan datos para guardar el archivo.' });
      }
      try {
        return await files.write(request.params.id, body.data.path, body.data);
      } catch (error) {
        return sendFilesError(reply, error);
      }
    },
  );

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
