import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  coolifyConnectionInputSchema,
  deployPlanSchema,
  proposalRequestSchema,
  type CoolifyCheck,
  type CoolifyConnection,
  type CoolifyOptions,
  type DeployProposal,
  type ProvisionResult,
} from '@devpod/shared';
import type { CoolifyConnectionStore } from '../coolify/connection.js';
import { GitHubError } from '../credentials/github.js';
import { CoolifyApiError, type CoolifyAdmin } from '../deploy/coolifyAdmin.js';
import { ProposalError } from '../deploy/proposal.js';
import { ProvisionError } from '../deploy/provision.js';
import { githubMessages } from './projects.js';

export interface CoolifyRoutesDeps {
  connection: CoolifyConnectionStore;
  /** A client for these credentials (the saved ones are checked before they are kept). */
  makeAdmin: (baseUrl: string, token: string) => CoolifyAdmin;
  /** The client of the saved connection, or null. */
  admin: () => CoolifyAdmin | null;
  /** Claude reads the repo and proposes how to deploy it. */
  propose: (projectId: string, repoId: string, help?: string) => Promise<DeployProposal>;
  provision: (projectId: string, plan: unknown) => Promise<ProvisionResult>;
  /** After the connection changed: the deploy statuses are asked again. */
  onConnectionChanged?: () => void;
}

const PROVISION_MESSAGES: Record<ProvisionError['code'], [number, string]> = {
  no_connection: [
    409,
    'Primero conecta Coolify con un token de escritura (Configuración → Coolify).',
  ],
  repo_missing: [404, 'No existe ese repo en el proyecto.'],
  repo_not_ready: [409, 'El repo todavía no está listo.'],
  already_has_app: [409, 'Este repo ya tiene una app de Coolify.'],
  in_progress: [409, 'Ya se está creando la app de este repo.'],
};

/**
 * Create the Coolify app of a repo from the PWA (F20). Admins only: the saved token can change
 * everything in Coolify. No answer carries the token.
 */
export function registerCoolifyRoutes(app: FastifyInstance, deps: CoolifyRoutesDeps): void {
  const failure = (error: unknown, reply: FastifyReply) => {
    if (error instanceof CoolifyApiError) {
      return reply.code(502).send({ error: 'coolify_error', message: error.message });
    }
    if (error instanceof ProvisionError) {
      const [status, message] = PROVISION_MESSAGES[error.code];
      return reply.code(status).send({ error: error.code, message });
    }
    if (error instanceof GitHubError) {
      const [status, message] = githubMessages[error.code];
      return reply.code(status).send({ error: error.code, message });
    }
    if (error instanceof ProposalError) {
      return reply.code(502).send({
        error: 'proposal_failed',
        message: 'Claude no pudo proponer una configuración. Llénala tú.',
      });
    }
    if (error instanceof z.ZodError) {
      const first = error.issues[0];
      return reply.code(400).send({
        error: 'invalid_plan',
        message: first?.message ?? 'Revisa los datos del formulario.',
        ...(first && first.path.length > 0 ? { field: first.path.join('.') } : {}),
      });
    }
    throw error;
  };

  const noConnection = (reply: FastifyReply) =>
    reply.code(409).send({
      error: 'no_connection',
      message: PROVISION_MESSAGES.no_connection[1],
    });

  app.get('/api/coolify/connection', async (): Promise<CoolifyConnection> =>
    deps.connection.summary(),
  );

  app.put('/api/coolify/connection', async (request, reply) => {
    const body = coolifyConnectionInputSchema.safeParse(request.body);
    if (!body.success) {
      const first = body.error.issues[0];
      return reply.code(400).send({
        error: 'invalid_connection',
        message: first?.message ?? 'Revisa la dirección y el token.',
        ...(first && first.path.length > 0 ? { field: String(first.path[0]) } : {}),
      });
    }
    try {
      // Checked before it is kept: a wrong address or a token without permission says so now.
      const { servers } = await deps.makeAdmin(body.data.url, body.data.token).check();
      deps.connection.save(body.data.url, body.data.token);
      deps.onConnectionChanged?.();
      return reply.send({ connection: deps.connection.summary(), servers } satisfies CoolifyCheck);
    } catch (error) {
      return failure(error, reply);
    }
  });

  app.delete('/api/coolify/connection', async (): Promise<CoolifyConnection> => {
    deps.connection.clear();
    deps.onConnectionChanged?.();
    return deps.connection.summary();
  });

  app.get('/api/coolify/options', async (_request, reply) => {
    const admin = deps.admin();
    if (!admin) return noConnection(reply);
    try {
      return reply.send((await admin.options()) satisfies CoolifyOptions);
    } catch (error) {
      return failure(error, reply);
    }
  });

  app.post<{ Params: { id: string } }>(
    '/api/projects/:id/coolify/proposal',
    async (request, reply) => {
      const body = proposalRequestSchema.safeParse(request.body);
      if (!body.success) {
        const first = body.error.issues[0];
        return reply.code(400).send({
          error: 'invalid_plan',
          message: first?.message ?? 'Falta el repo.',
          ...(first && first.path.length > 0 ? { field: first.path.join('.') } : {}),
        });
      }
      try {
        return reply.send(await deps.propose(request.params.id, body.data.repoId, body.data.help));
      } catch (error) {
        return failure(error, reply);
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/projects/:id/coolify/provision',
    async (request, reply) => {
      const plan = deployPlanSchema.safeParse(request.body);
      if (!plan.success) return failure(plan.error, reply);
      try {
        return reply.send(await deps.provision(request.params.id, plan.data));
      } catch (error) {
        return failure(error, reply);
      }
    },
  );
}
