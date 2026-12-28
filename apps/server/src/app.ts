import Fastify, { type FastifyInstance } from 'fastify';
import type { SessionService } from './agent/sessions.js';
import { registerAuth, type Auth } from './auth/index.js';
import type { LoginLimiter } from './auth/password.js';
import type { ProjectService } from './projects/service.js';
import type { ProjectChanges } from './projects/changes.js';
import type { ProjectFiles } from './projects/files.js';
import type { DeployService } from './deploy/status.js';
import { registerDeployRoutes } from './routes/deploy.js';
import { registerRollbackRoutes } from './routes/rollback.js';
import { DEV_VERSION, DEV_VERSIONS, type AppVersions } from './version.js';
import { registerDatabaseRoutes } from './routes/database.js';
import { registerContextRoutes } from './routes/context.js';
import type { ProjectContext } from './projects/context.js';
import type { DatabaseService } from './database/service.js';
import type { Rollback } from './deploy/rollback.js';
import { registerChangesRoutes } from './routes/changes.js';
import { registerFileRoutes } from './routes/files.js';
import { registerAgentRoutes } from './routes/agents.js';
import type { AgentStore } from './agents/store.js';
import { registerOrchestrationRoutes } from './routes/orchestrations.js';
import type { OrchestrationEngine } from './orchestrations/engine.js';
import { registerProjectRoutes, registerRepoRoutes } from './routes/projects.js';
import type { RepoService } from './projects/repoService.js';
import { registerSessionSocket, type SessionSocketOptions } from './routes/session-socket.js';
import { registerSessionRoutes } from './routes/sessions.js';
import { registerWebApp } from './web/static.js';
import { registerWorkflowRoutes } from './routes/workflows.js';
import type { WorkflowEngine } from './workflows/engine.js';
import type { PushService } from './push/service.js';
import { registerPushRoutes } from './routes/push.js';
import { registerClaudeRoutes, type ClaudeRoutesDeps } from './routes/claude.js';
import { registerCoolifyRoutes, type CoolifyRoutesDeps } from './routes/coolify.js';
import { registerCursorRoutes, type CursorRoutesDeps } from './routes/cursor.js';
import { registerStatusRoutes, type StatusOptions } from './routes/status.js';
import { registerUserRoutes } from './routes/users.js';
import { registerConnectorRoutes, type ConnectorRouteOptions } from './routes/connectors.js';
import { registerGithubRoutes } from './routes/github.js';
import type { GithubTokens } from './credentials/tokens.js';
import type { ConnectorStore } from './connectors/store.js';
import { registerMemberRoutes } from './routes/members.js';
import { registerAccessCheck, registerRoutePolicies, type ProjectAccess } from './auth/access.js';

export interface AppDeps {
  /** Required: there is no way to build the app without an access layer. */
  auth: Auth;
  /** Projects per person (F11-02). Omitted (tests of other routes): every project is open. */
  access?: ProjectAccess;
  loginLimiter?: LoginLimiter;
  /** Proxies in front (request.ip is read past them, for the login limiter). Default 0. */
  trustProxyHops?: number;
  projects: ProjectService;
  /** Extra repos of a project (F5). */
  repos?: RepoService;
  sessions?: SessionService;
  changes?: ProjectChanges;
  /** The file explorer (F14). */
  files?: ProjectFiles;
  /** Global agents (F10-01). */
  agents?: AgentStore;
  /** Orchestrations of the agents (F10-02). */
  orchestrations?: OrchestrationEngine;
  /** Each person's MCP connectors (F12). */
  connectors?: ConnectorRouteOptions & { store: ConnectorStore };
  /** Each person's saved GitHub tokens (F16). */
  githubTokens?: GithubTokens;
  deploy?: DeployService;
  rollback?: Rollback;
  /** What this server and the PWA it serves are (F36); without it, "dev". */
  versions?: AppVersions;
  database?: DatabaseService;
  /** What the AIs should know about each project (F39). */
  context?: ProjectContext;
  workflows?: WorkflowEngine;
  push?: PushService;
  /** Claude token expiry for GET /api/status. */
  status?: StatusOptions;
  /** Sign in with Claude from the app (F19). */
  claude?: ClaudeRoutesDeps;
  /** Create the Coolify app of a repo (F20). */
  coolify?: CoolifyRoutesDeps;
  /** The Cursor API key of the pod (F22). */
  cursor?: CursorRoutesDeps;
  logger?: boolean;
  socket?: SessionSocketOptions;
  /** Folder of the built PWA; omitted, only the API is served. */
  webDist?: string;
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({
    logger: deps.logger
      ? {
          redact: [
            'req.headers.authorization',
            'req.headers.cookie',
            'req.headers["cf-access-jwt-assertion"]',
            'res.headers["set-cookie"]',
          ],
        }
      : false,
    bodyLimit: 64 * 1024,
    // Trust only the N nearest hops (Fastify ignores a bare number): X-Forwarded-For entries
    // a client wrote itself, further back, are never believed.
    trustProxy: (_address: string, hop: number) => hop < (deps.trustProxyHops ?? 0),
  });

  // A browser that runs an older PWA than the one served now may not use the API (F36).
  const versions = deps.versions ?? DEV_VERSIONS;
  app.addHook('onRequest', async (request, reply) => {
    if (versions.web === DEV_VERSION) return;
    const [path = '', query = ''] = request.url.split('?');
    if (!path.startsWith('/api/') || path === '/api/version' || path === '/api/health') return;
    const header = request.headers['x-devpod-web'];
    // A browser cannot set headers on a WebSocket: it says its version in the address.
    const sent =
      typeof header === 'string'
        ? header
        : request.headers.upgrade
          ? new URLSearchParams(query).get('v')
          : null;
    if (sent === null || sent === '' || sent === DEV_VERSION || sent === versions.web) return;
    return reply.code(426).header('cache-control', 'no-store').send({
      error: 'client_outdated',
      message: 'Hay una versión nueva de la aplicación. Actualiza para seguir usándola.',
      web: versions.web,
    });
  });

  // Before any route: each one gets its policy, and one without a policy fails here.
  registerRoutePolicies(app);
  registerAuth(app, deps.auth, deps.loginLimiter);
  registerAccessCheck(app, deps.access);
  app.get('/api/health', { config: { public: true } }, async () => ({ status: 'ok' }));
  // Public: the PWA asks it before anyone has signed in, and it only says version numbers (F36).
  app.get('/api/version', { config: { public: true } }, async (_request, reply) =>
    reply.header('cache-control', 'no-store').send({
      web: versions.web,
      server: versions.server,
      commit: versions.commit.slice(0, 7),
      builtAt: versions.builtAt,
    }),
  );
  app.addHook('onSend', async (_request, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-frame-options', 'DENY');
  });
  registerStatusRoutes(app, deps.status ?? {});
  if (deps.claude) registerClaudeRoutes(app, deps.claude);
  if (deps.coolify) registerCoolifyRoutes(app, deps.coolify);
  if (deps.cursor) registerCursorRoutes(app, deps.cursor);
  registerUserRoutes(app, deps.auth);
  registerProjectRoutes(app, deps.projects, deps.access);
  if (deps.access) registerMemberRoutes(app, deps.access, deps.auth);
  if (deps.repos) registerRepoRoutes(app, deps.repos);
  if (deps.changes) registerChangesRoutes(app, deps.changes);
  if (deps.files) registerFileRoutes(app, deps.files);
  if (deps.agents) registerAgentRoutes(app, deps.agents);
  if (deps.connectors) registerConnectorRoutes(app, deps.connectors.store, deps.connectors);
  if (deps.githubTokens) registerGithubRoutes(app, deps.githubTokens);
  if (deps.orchestrations) registerOrchestrationRoutes(app, deps.orchestrations);
  if (deps.deploy) registerDeployRoutes(app, deps.deploy);
  if (deps.rollback) registerRollbackRoutes(app, deps.rollback);
  if (deps.database) registerDatabaseRoutes(app, deps.database);
  if (deps.context) registerContextRoutes(app, deps.context);
  if (deps.workflows) registerWorkflowRoutes(app, deps.workflows);
  if (deps.push) registerPushRoutes(app, deps.push);
  if (deps.sessions) {
    registerSessionRoutes(app, deps.sessions);
    const { access } = deps;
    registerSessionSocket(app, deps.sessions, deps.auth, {
      ...deps.socket,
      ...(access
        ? {
            canOpen: (user, sessionId) => {
              const projectId = access.projectOf('session', sessionId);
              return projectId !== undefined && access.level(user, projectId) !== null;
            },
          }
        : {}),
    });
  }

  if (deps.webDist !== undefined) registerWebApp(app, deps.webDist);

  app.setErrorHandler((error, request, reply) => {
    const statusCode =
      typeof error === 'object' && error !== null && 'statusCode' in error
        ? error.statusCode
        : undefined;
    const status = typeof statusCode === 'number' ? statusCode : 500;
    if (status >= 500) request.log.error({ err: error }, 'request failed');
    // Never echo internal messages: they may contain paths or command output.
    return reply
      .code(status)
      .send(
        status >= 500
          ? { error: 'internal_error', message: 'Error interno del servidor' }
          : { error: 'bad_request', message: 'Solicitud inválida' },
      );
  });

  return app;
}
