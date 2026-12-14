import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { GitHubError, type GitHubErrorCode } from '../credentials/github.js';
import { ProjectError, type ProjectErrorCode, type ProjectService } from '../projects/service.js';

// User-facing texts in Spanish (UI language); codes stay in English.
const messages: Record<GitHubErrorCode | ProjectErrorCode, [number, string]> = {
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
};

// The form field each error belongs to, so the PWA can show it next to that field.
const fields: Partial<Record<GitHubErrorCode | ProjectErrorCode, string>> = {
  invalid_url: 'repoUrl',
  repo_not_found: 'repoUrl',
  invalid_token: 'token',
  no_push_permission: 'token',
  invalid_name: 'name',
  slug_taken: 'name',
  slug_archived: 'name',
  folder_exists: 'name',
  name_taken: 'name',
};

function sendError(reply: FastifyReply, code: GitHubErrorCode | ProjectErrorCode): FastifyReply {
  const [status, message] = messages[code];
  const field = fields[code];
  return reply.code(status).send({ error: code, message, ...(field ? { field } : {}) });
}

export function registerProjectRoutes(app: FastifyInstance, projects: ProjectService): void {
  app.get('/api/projects', async () => projects.list());

  app.post('/api/projects', async (request, reply) => {
    try {
      const { project } = await projects.create(request.body as never);
      return reply.code(202).send(project);
    } catch (error) {
      if (error instanceof z.ZodError) {
        const first = error.issues[0];
        return reply.code(400).send({
          error: 'invalid_input',
          message: first?.message ?? 'Datos inválidos',
          field: first?.path.join('.'),
        });
      }
      if (error instanceof GitHubError || error instanceof ProjectError) {
        return sendError(reply, error.code);
      }
      throw error;
    }
  });

  app.patch<{ Params: { id: string } }>('/api/projects/:id', async (request, reply) => {
    try {
      return await projects.update(request.params.id, request.body as never);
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
