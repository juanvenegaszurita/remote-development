import type { FastifyInstance, FastifyReply } from 'fastify';
import { agentInputSchema, agentUpdateSchema } from '@devpod/shared';
import type { z } from 'zod';
import { AgentError, type AgentErrorCode, type AgentStore } from '../agents/store.js';

const messages: Record<AgentErrorCode, [number, string]> = {
  agent_not_found: [404, 'No existe ese agente.'],
  agent_exists: [409, 'Ya hay un agente con ese nombre.'],
  too_many_agents: [409, 'Se llegó al máximo de agentes (30). Borra alguno antes de crear otro.'],
};

function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  const first = error.issues[0];
  return reply.code(400).send({
    error: 'invalid_input',
    message: first?.message ?? 'Datos inválidos',
    field: first?.path.join('.'),
  });
}

export function sendAgentError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof AgentError) {
    const [status, message] = messages[error.code];
    return reply.code(status).send({ error: error.code, message });
  }
  throw error;
}

/** Global agents (F10-01): /api/agents. */
export function registerAgentRoutes(app: FastifyInstance, agents: AgentStore): void {
  app.get('/api/agents', async () => agents.list());

  app.post('/api/agents', async (request, reply) => {
    const input = agentInputSchema.safeParse(request.body ?? {});
    if (!input.success) return invalid(reply, input.error);
    try {
      return reply.code(201).send(agents.create(input.data));
    } catch (error) {
      return sendAgentError(reply, error);
    }
  });

  app.patch<{ Params: { id: string } }>('/api/agents/:id', async (request, reply) => {
    const input = agentUpdateSchema.safeParse(request.body ?? {});
    if (!input.success) return invalid(reply, input.error);
    try {
      return agents.update(request.params.id, input.data);
    } catch (error) {
      return sendAgentError(reply, error);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/agents/:id', async (request, reply) => {
    try {
      agents.remove(request.params.id);
      return reply.code(204).send();
    } catch (error) {
      return sendAgentError(reply, error);
    }
  });
}
