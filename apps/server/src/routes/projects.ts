import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { GitHubError, type GitHubErrorCode } from '../credentials/github.js';
import {
  FieldError,
  ProjectError,
  type ProjectErrorCode,
  type ProjectService,
} from '../projects/service.js';
import { RepoError, type RepoErrorCode, type RepoService } from '../projects/repoService.js';
import { repoDto } from '../projects/repos.js';
import type { ProjectAccess } from '../auth/access.js';
import { currentUser } from '../auth/index.js';

// User-facing texts in Spanish (UI language); codes stay in English.
type ErrorCode = GitHubErrorCode | ProjectErrorCode | RepoErrorCode;

export const githubMessages: Record<GitHubErrorCode, [number, string]> = {
  invalid_url: [
    400,
    'El link debe ser un repo de GitHub por HTTPS: https://github.com/usuario/repo',
  ],
  invalid_token: [
    422,
    'GitHub rechazó el token. Revisa que esté bien copiado y que no haya vencido.',
  ],
  repo_not_found: [422, 'No se encontró el repo, o el token no tiene acceso a él.'],
  no_push_permission: [
    422,
    'El token no puede subir cambios a este repo. Dale el permiso Contents: lectura y escritura.',
  ],
  github_unavailable: [502, 'GitHub no respondió. Intenta de nuevo en un momento.'],
  saved_token_not_found: [422, 'Ese token guardado ya no existe. Elige otro.'],
  no_admin_permission: [
    422,
    'El token de GitHub no puede agregar claves de despliegue a este repo. Dale el permiso Administration: lectura y escritura.',
  ],
  no_create_permission: [
    422,
    'GitHub no deja crear repos con este token. Dale el permiso Administration: lectura y escritura y acceso a todos los repos (All repositories).',
  ],
  owner_not_found: [422, 'No existe esa organización, o el token no puede crear repos en ella.'],
  repo_name_rejected: [
    409,
    'GitHub no aceptó ese nombre: puede que ya exista un repo con él en esa cuenta.',
  ],
};

const messages: Record<ErrorCode, [number, string]> = {
  ...githubMessages,
  invalid_name: [400, 'El nombre debe tener al menos una letra o un número.'],
  slug_taken: [409, 'Ya existe un proyecto con ese nombre.'],
  slug_archived: [
    409,
    'Hay un proyecto archivado con ese nombre (su carpeta sigue en el servidor). Elige otro nombre.',
  ],
  folder_exists: [409, 'Ya existe una carpeta para ese proyecto en el servidor.'],
  project_not_found: [404, 'No existe ese proyecto.'],
  project_not_failed: [409, 'Solo se puede eliminar un proyecto cuya creación falló.'],
  project_creating: [409, 'El proyecto todavía se está creando. Espera a que termine.'],
  project_busy: [
    409,
    'Claude está trabajando en este proyecto (o se está publicando). Espera a que termine, o detén el turno, y vuelve a intentarlo.',
  ],
  name_taken: [409, 'Ya existe un proyecto con ese nombre.'],
  confirm_mismatch: [400, 'Escribe el nombre del proyecto tal como está para confirmar.'],
  project_not_ready: [409, 'El proyecto no está listo.'],
  repo_missing: [404, 'No existe ese repo en el proyecto.'],
  repo_creating: [409, 'El repo todavía se está clonando. Espera a que termine.'],
  repo_duplicate: [409, 'Ese repo ya es parte del proyecto.'],
  folder_invalid: [
    400,
    'Esa carpeta no se puede usar: está reservada (specs, graphify-out, node_modules o empieza con punto).',
  ],
  folder_taken: [409, 'Esa carpeta ya existe en el proyecto. Elige otro nombre de carpeta.'],
  too_many_repos: [409, 'Un proyecto puede tener hasta 5 repos adicionales.'],
};

// The form field each error belongs to, so the PWA can show it next to that field.
const fields: Partial<Record<ErrorCode, string>> = {
  invalid_url: 'repoUrl',
  repo_not_found: 'repoUrl',
  invalid_token: 'token',
  no_push_permission: 'token',
  saved_token_not_found: 'token',
  invalid_name: 'name',
  slug_taken: 'name',
  slug_archived: 'name',
  folder_exists: 'name',
  name_taken: 'name',
  repo_duplicate: 'repoUrl',
  owner_not_found: 'repoUrl',
  repo_name_rejected: 'repoUrl',
  no_create_permission: 'token',
  no_admin_permission: 'token',
  folder_invalid: 'folder',
  folder_taken: 'folder',
  confirm_mismatch: 'confirm',
};

function sendError(reply: FastifyReply, code: ErrorCode, fieldOverride?: string): FastifyReply {
  const [status, message] = messages[code];
  const field = fieldOverride ?? fields[code];
  return reply.code(status).send({ error: code, message, ...(field ? { field } : {}) });
}

export function registerProjectRoutes(
  app: FastifyInstance,
  projects: ProjectService,
  /** Projects per person (F11-02); without it, everyone sees every project. */
  access?: ProjectAccess,
): void {
  app.get('/api/projects', async (request) => {
    const all = projects.list();
    if (!access) return all;
    const user = currentUser(request);
    return all.flatMap((project) => {
      const level = access.level(user, project.id);
      return level === null ? [] : [{ ...project, access: level }];
    });
  });

  app.post('/api/projects', async (request, reply) => {
    try {
      const { project } = await projects.create(request.body as never, currentUser(request).id);
      if (!access) return reply.code(202).send(project);
      access.setOwner(project.id, currentUser(request).id);
      return reply.code(202).send({ ...project, access: 'owner' });
    } catch (error) {
      if (error instanceof z.ZodError) {
        const first = error.issues[0];
        return reply.code(400).send({
          error: 'invalid_input',
          message: first?.message ?? 'Datos inválidos',
          field: first?.path.join('.'),
        });
      }
      if (error instanceof FieldError) return sendError(reply, error.inner.code, error.field);
      if (error instanceof GitHubError || error instanceof ProjectError) {
        return sendError(reply, error.code);
      }
      throw error;
    }
  });

  app.patch<{ Params: { id: string } }>('/api/projects/:id', async (request, reply) => {
    try {
      return await projects.update(
        request.params.id,
        request.body as never,
        currentUser(request).id,
      );
    } catch (error) {
      if (error instanceof z.ZodError) {
        const first = error.issues[0];
        return reply.code(400).send({
          error: 'invalid_input',
          message: first?.message ?? 'Datos inválidos',
          ...(first && first.path.length > 0 ? { field: first.path.join('.') } : {}),
        });
      }
      if (error instanceof GitHubError || error instanceof ProjectError) {
        return sendError(reply, error.code);
      }
      throw error;
    }
  });

  app.post<{ Params: { id: string } }>('/api/projects/:id/purge', async (request, reply) => {
    const body = z.object({ confirm: z.string().max(200) }).safeParse(request.body);
    if (!body.success) return sendError(reply, 'confirm_mismatch');
    try {
      await projects.purge(request.params.id, body.data.confirm);
      return reply.code(204).send();
    } catch (error) {
      if (error instanceof ProjectError) return sendError(reply, error.code);
      throw error;
    }
  });

  app.delete<{ Params: { id: string } }>('/api/projects/:id', async (request, reply) => {
    try {
      await projects.remove(request.params.id);
      return reply.code(204).send();
    } catch (error) {
      if (error instanceof ProjectError) return sendError(reply, error.code);
      throw error;
    }
  });
}

/** The extra repos of a project (F5): add, edit, remove. */
export function registerRepoRoutes(app: FastifyInstance, repos: RepoService): void {
  const handle = (reply: FastifyReply, error: unknown): FastifyReply => {
    if (error instanceof z.ZodError) {
      const first = error.issues[0];
      return reply.code(400).send({
        error: 'invalid_input',
        message: first?.message ?? 'Datos inválidos',
        ...(first && first.path.length > 0 ? { field: first.path.join('.') } : {}),
      });
    }
    if (error instanceof GitHubError || error instanceof RepoError) {
      return sendError(reply, error.code);
    }
    throw error;
  };

  app.post<{ Params: { id: string } }>('/api/projects/:id/repos', async (request, reply) => {
    try {
      const repo = await repos.add(
        request.params.id,
        request.body as never,
        currentUser(request).id,
      );
      return reply.code(202).send(repoDto(repo));
    } catch (error) {
      return handle(reply, error);
    }
  });

  app.patch<{ Params: { id: string; repoId: string } }>(
    '/api/projects/:id/repos/:repoId',
    async (request, reply) => {
      try {
        return repoDto(
          repos.update(request.params.id, request.params.repoId, request.body as never),
        );
      } catch (error) {
        return handle(reply, error);
      }
    },
  );

  app.delete<{ Params: { id: string; repoId: string } }>(
    '/api/projects/:id/repos/:repoId',
    async (request, reply) => {
      try {
        await repos.remove(request.params.id, request.params.repoId);
        return reply.code(204).send();
      } catch (error) {
        return handle(reply, error);
      }
    },
  );
}
