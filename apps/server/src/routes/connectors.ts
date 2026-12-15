import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  ADMIN_CONNECTOR_TEMPLATES,
  connectorInputSchema,
  connectorUpdateSchema,
  type ConnectorInput,
  type ConnectorProbe,
} from '@devpod/shared';
import { currentUser } from '../auth/index.js';
import {
  connectorCheck,
  ConnectorError,
  mcpServerOf,
  type ConnectorErrorCode,
  type ConnectorStore,
  type McpServerConfig,
} from '../connectors/store.js';
import type { ProbeCheck } from '../connectors/probe.js';

const messages: Record<ConnectorErrorCode, [number, string]> = {
  connector_not_found: [404, 'No existe ese conector.'],
  connector_exists: [409, 'Ya tienes un conector con ese nombre.'],
  too_many_connectors: [409, 'Se llegó al máximo de conectores (20). Borra alguno antes.'],
  admin_only_template: [403, 'Solo un administrador agrega conectores por URL o por comando.'],
};

function sendConnectorError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof ConnectorError) {
    const [status, message] = messages[error.code];
    return reply.code(status).send({ error: error.code, message });
  }
  throw error;
}

export interface ConnectorRouteOptions {
  /** Private folder for the probe's files (as the runner's privateDir). */
  privateDir?: string;
  /** Environment of a local command while it is probed (no server secrets). */
  probeEnv?: NodeJS.ProcessEnv;
  probe: (
    server: McpServerConfig,
    env: NodeJS.ProcessEnv,
    check: ProbeCheck | undefined,
  ) => Promise<ConnectorProbe>;
}

/** Each person's connectors (F12): /api/connectors. Nobody sees or changes another's. */
export function registerConnectorRoutes(
  app: FastifyInstance,
  connectors: ConnectorStore,
  options: ConnectorRouteOptions,
): void {
  /** One probe at a time per person: each may start a process. */
  const probing = new Set<string>();

  app.get('/api/connectors', async (request) => connectors.list(currentUser(request).id));

  app.post('/api/connectors', async (request, reply) => {
    const input = connectorInputSchema.safeParse(request.body ?? {});
    if (!input.success) {
      const first = input.error.issues[0];
      return reply.code(400).send({
        error: 'invalid_input',
        message: first?.message ?? 'Datos inválidos',
        field: first?.path.join('.'),
      });
    }
    const user = currentUser(request);
    try {
      return reply.code(201).send(connectors.add(user.id, user.role === 'admin', input.data));
    } catch (error) {
      return sendConnectorError(reply, error);
    }
  });

  app.patch<{ Params: { id: string } }>('/api/connectors/:id', async (request, reply) => {
    const input = connectorUpdateSchema.safeParse(request.body ?? {});
    if (!input.success) {
      return reply.code(400).send({ error: 'invalid_input', message: 'Datos inválidos' });
    }
    try {
      return connectors.setEnabled(currentUser(request).id, request.params.id, input.data.enabled);
    } catch (error) {
      return sendConnectorError(reply, error);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/connectors/:id', async (request, reply) => {
    try {
      connectors.remove(currentUser(request).id, request.params.id);
      return reply.code(204).send();
    } catch (error) {
      return sendConnectorError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>('/api/connectors/:id/probe', async (request, reply) => {
    const user = currentUser(request);
    let input: ConnectorInput;
    try {
      input = connectors.input(user.id, request.params.id);
    } catch (error) {
      return sendConnectorError(reply, error);
    }
    // A former admin's URL or command connector is not run for them (as in their turns).
    if (user.role !== 'admin' && ADMIN_CONNECTOR_TEMPLATES.includes(input.template)) {
      return sendConnectorError(reply, new ConnectorError('admin_only_template', 'admin only'));
    }
    if (probing.has(user.id)) {
      return reply.code(409).send({
        error: 'probe_running',
        message: 'Ya hay una prueba en curso. Espera a que termine.',
      });
    }
    probing.add(user.id);
    const base = options.privateDir ?? tmpdir();
    mkdirSync(base, { recursive: true, mode: 0o700 });
    const dir = mkdtempSync(join(base, 'devpod-probe-'));
    try {
      return await options.probe(
        mcpServerOf(input, dir),
        options.probeEnv ?? {},
        connectorCheck(input),
      );
    } finally {
      probing.delete(user.id);
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
