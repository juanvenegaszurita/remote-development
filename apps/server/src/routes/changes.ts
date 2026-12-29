import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { gitOperationSchema, publishInputSchema } from '@devpod/shared';
import { GitOpError } from '../git/branches.js';
import { GITOP_TEXT } from '../projects/gitOps.js';
import { PublishError, type PublishErrorCode } from '../git/publish.js';
import { SyncError, type SyncErrorCode } from '../git/sync.js';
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
  repo_not_found: [404, 'Ese repo no está en el proyecto.'],
  publish_unavailable: [409, 'Este proyecto no tiene un token de GitHub guardado para publicar.'],
  suggest_failed: [502, 'Claude no pudo sugerir un mensaje. Escríbelo tú.'],
  base_missing: [
    409,
    'No se encontró el último commit publicado en la carpeta del proyecto (¿se reescribió el historial?).',
  ],
};

const publishMessages: Record<PublishErrorCode, [number, string]> = {
  nothing_to_publish: [409, 'No hay cambios para publicar.'],
  invalid_branch: [400, 'La rama de preview del proyecto no es un nombre de rama válido.'],
  invalid_message: [400, 'El mensaje del commit está vacío o es demasiado largo.'],
  preview_diverged: [
    409,
    'La rama de preview (o la de la feature) en GitHub tiene commits que no están aquí. No se forzó el push: usa «Traer de GitHub» en Cambios y vuelve a publicar.',
  ],
  push_rejected: [
    422,
    'GitHub rechazó el push (¿rama protegida o token sin permiso de escritura?). El commit quedó guardado en el pod.',
  ],
  push_failed: [
    502,
    'No se pudo subir a GitHub. El commit quedó guardado en el pod; puedes reintentar.',
  ],
};

const syncMessages: Record<SyncErrorCode, [number, string]> = {
  fetch_rejected: [
    422,
    'GitHub no dejó leer el repo (¿token sin acceso o repo inexistente?). No se cambió nada.',
  ],
  fetch_failed: [502, 'No se pudo leer la rama en GitHub. No se cambió nada; puedes reintentar.'],
};

export function sendChangesError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof GitOpError) {
    const [status, message] = GITOP_TEXT[error.code];
    return reply.code(status).send({ error: error.code, message });
  }
  if (error instanceof SyncError) {
    const [status, message] = syncMessages[error.code];
    return reply.code(status).send({ error: error.code, message });
  }
  if (error instanceof PublishError) {
    const [status, message] = publishMessages[error.code];
    return reply.code(status).send({ error: error.code, message });
  }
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
const versionBody = z.object({
  version: z.string().min(1).max(128),
  /** Only this repo of the project (F5). */
  repo: z.string().min(1).max(64).optional(),
});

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
      return await changes.discard(request.params.id, body.data.version, body.data.repo);
    } catch (error) {
      return sendChangesError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>('/api/projects/:id/publish', async (request, reply) => {
    const body = publishInputSchema.safeParse(request.body);
    if (!body.success) {
      const first = body.error.issues[0];
      return reply.code(400).send({
        error: 'invalid_input',
        message: first?.message ?? 'Datos inválidos',
        field: first?.path.join('.'),
      });
    }
    try {
      return await changes.publish(request.params.id, body.data);
    } catch (error) {
      return sendChangesError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>('/api/projects/:id/sync', async (request, reply) => {
    try {
      return await changes.sync(request.params.id);
    } catch (error) {
      return sendChangesError(reply, error);
    }
  });

  app.get<{ Params: { id: string }; Querystring: { repo?: string } }>(
    '/api/projects/:id/git',
    async (request, reply) => {
      try {
        return await changes.git.status(request.params.id, request.query.repo);
      } catch (error) {
        return sendChangesError(reply, error);
      }
    },
  );

  app.post<{ Params: { id: string } }>('/api/projects/:id/git', async (request, reply) => {
    const body = gitOperationSchema.safeParse(request.body);
    if (!body.success) {
      const first = body.error.issues[0];
      return reply.code(400).send({
        error: 'invalid_input',
        message: first?.message ?? 'Datos inválidos',
        field: first?.path.join('.'),
      });
    }
    try {
      return await changes.git.run(request.params.id, body.data);
    } catch (error) {
      return sendChangesError(reply, error);
    }
  });

  app.get<{ Params: { id: string } }>('/api/projects/:id/publishes', async (request, reply) => {
    try {
      return changes.history(request.params.id);
    } catch (error) {
      return sendChangesError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>(
    '/api/projects/:id/publish/suggestion',
    async (request, reply) => {
      try {
        return { message: await changes.suggestMessage(request.params.id) };
      } catch (error) {
        return sendChangesError(reply, error);
      }
    },
  );
}
