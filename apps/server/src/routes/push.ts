import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { currentUser } from '../auth/index.js';
import { PushError, type PushService } from '../push/service.js';

const messages: Record<PushError['code'], [number, string]> = {
  invalid_subscription: [400, 'La suscripción del navegador no es válida.'],
  unknown_push_service: [400, 'El navegador usa un servicio de notificaciones desconocido.'],
  too_many_subscriptions: [409, 'Hay demasiados dispositivos con notificaciones activas.'],
};

const endpointBody = z.object({ endpoint: z.string().min(1).max(2048) });

export function registerPushRoutes(app: FastifyInstance, push: PushService): void {
  app.get('/api/push/key', async () => ({ publicKey: push.publicKey() }));

  app.post('/api/push/subscriptions', async (request, reply) => {
    try {
      push.subscribe(request.body, currentUser(request).id);
      return reply.code(204).send();
    } catch (error) {
      if (error instanceof PushError) {
        const [status, message] = messages[error.code];
        return reply.code(status).send({ error: error.code, message });
      }
      throw error;
    }
  });

  app.delete('/api/push/subscriptions', async (request, reply) => {
    const parsed = endpointBody.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid_input', message: 'Falta el endpoint' });
    }
    push.unsubscribe(parsed.data.endpoint, currentUser(request).id);
    return reply.code(204).send();
  });

  // To check from the PWA that notices arrive.
  app.post('/api/push/test', async (request, reply) => {
    await push.notify(
      {
        title: 'DevPod',
        body: 'Las notificaciones funcionan.',
        url: '#/',
        tag: 'devpod-test',
      },
      [currentUser(request).id],
    );
    return reply.code(204).send();
  });
}
