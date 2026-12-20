import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createSessionInputSchema, renameSessionInputSchema } from '@devpod/shared';
import { SessionError, type SessionErrorCode, type SessionService } from '../agent/sessions.js';

const messages: Record<SessionErrorCode, [number, string]> = {
  project_not_found: [404, 'No existe ese proyecto.'],
  project_not_ready: [
    409,
    'El proyecto todavía no está listo (se está clonando o falló al crearse).',
  ],
  session_not_found: [404, 'No existe esa sesión.'],
  empty_message: [400, 'El mensaje está vacío.'],
  session_busy: [
    409,
    'Esta conversación tiene un turno en curso o en cola. Espera a que termine (o detenlo).',
  ],
  provider_unavailable: [
    409,
    'Ese proveedor no está disponible en este pod: falta instalarlo o ponerle su API key.',
  ],
};

export function registerSessionRoutes(app: FastifyInstance, sessions: SessionService): void {
  const handle = <T>(fn: () => T) => {
    try {
      return { ok: true as const, value: fn() };
    } catch (error) {
      if (error instanceof SessionError) return { ok: false as const, code: error.code };
      throw error;
    }
  };

  app.post<{ Params: { id: string } }>('/api/projects/:id/sessions', async (request, reply) => {
    const input = createSessionInputSchema.safeParse(request.body ?? {});
    if (!input.success) {
      return reply.code(400).send({ error: 'invalid_input', message: 'Título inválido' });
    }
    const result = handle(() =>
      sessions.create(request.params.id, input.data.title, input.data.provider),
    );
    if (!result.ok) {
      const [status, message] = messages[result.code];
      return reply.code(status).send({ error: result.code, message });
    }
    return reply.code(201).send(result.value);
  });

  app.get<{ Params: { id: string } }>('/api/projects/:id/sessions', async (request) =>
    sessions.listForProject(request.params.id),
  );

  app.patch<{ Params: { id: string } }>('/api/sessions/:id', async (request, reply) => {
    const input = renameSessionInputSchema.safeParse(request.body ?? {});
    if (!input.success) {
      return reply.code(400).send({
        error: 'invalid_input',
        message: input.error.issues[0]?.message ?? 'Nombre inválido',
        field: 'title',
      });
    }
    const result = handle(() => sessions.rename(request.params.id, input.data.title));
    if (!result.ok) {
      const [status, message] = messages[result.code];
      return reply.code(status).send({ error: result.code, message });
    }
    return result.value;
  });

  app.delete<{ Params: { id: string } }>('/api/sessions/:id', async (request, reply) => {
    const result = handle(() => sessions.remove(request.params.id));
    if (!result.ok) {
      const [status, message] = messages[result.code];
      return reply.code(status).send({ error: result.code, message });
    }
    return reply.code(204).send();
  });

  app.get<{ Params: { id: string } }>('/api/sessions/:id/messages', async (request, reply) => {
    const result = handle(() => sessions.messages(request.params.id));
    if (!result.ok) {
      const [status, message] = messages[result.code];
      return reply.code(status).send({ error: result.code, message });
    }
    return result.value;
  });

  // Screenshots of the browser tool (F7-05). The id is a random UUID; the API's access layer applies.
  app.get<{ Params: { id: string } }>('/api/tool-images/:id', async (request, reply) => {
    const id = z.uuid().safeParse(request.params.id);
    const image = id.success ? sessions.toolImage(id.data) : undefined;
    if (!image)
      return reply.code(404).send({ error: 'image_not_found', message: 'No existe esa imagen.' });
    return reply
      .header('content-type', image.mediaType)
      .header('cache-control', 'private, max-age=31536000, immutable')
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "default-src 'none'")
      .send(image.data);
  });

  app.post<{ Params: { id: string } }>('/api/sessions/:id/stop', async (request, reply) => {
    if (!sessions.get(request.params.id)) {
      const [status, message] = messages.session_not_found;
      return reply.code(status).send({ error: 'session_not_found', message });
    }
    return { stopped: sessions.stop(request.params.id) };
  });
}
