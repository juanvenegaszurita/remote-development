import type { Database } from 'better-sqlite3';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { OWNER_USER_ID, type CurrentUser, type ProjectMemberDto } from '@devpod/shared';

/** How a person reaches a project; null: not at all. */
export type ProjectAccessLevel = 'owner' | 'shared' | 'admin';

/** Records whose project an id names (the session of a chat, the run of a workflow...). */
export type ProjectRef = 'project' | 'session' | 'workflow' | 'toolImage' | 'orchestrationRun';

export type MemberErrorCode = 'user_not_found' | 'already_member' | 'not_member';

export class MemberError extends Error {
  override name = 'MemberError';
  constructor(
    readonly code: MemberErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface ProjectAccess {
  level(user: CurrentUser, projectId: string): ProjectAccessLevel | null;
  /** The project an id belongs to, or undefined if there is no such record. */
  projectOf(ref: ProjectRef, id: string): string | undefined;
  setOwner(projectId: string, userId: string): void;
  /** The owner first, then the people it was shared with. */
  members(projectId: string): ProjectMemberDto[];
  addMember(projectId: string, email: string): ProjectMemberDto;
  removeMember(projectId: string, userId: string): void;
  /** Everyone who may open the project: owner, members and every admin. */
  usersWithAccess(projectId: string): string[];
}

interface MemberRow {
  id: string;
  email: string | null;
  name: string;
}

export function createProjectAccess(db: Database): ProjectAccess {
  const q = {
    owner: db.prepare<[string], { owner_id: string | null }>(
      'SELECT owner_id FROM projects WHERE id = ?',
    ),
    isMember: db.prepare<[string, string], { n: number }>(
      'SELECT 1 AS n FROM project_members WHERE project_id = ? AND user_id = ?',
    ),
    setOwner: db.prepare<[string, string]>('UPDATE projects SET owner_id = ? WHERE id = ?'),
    ownerRow: db.prepare<[string], MemberRow>(
      'SELECT u.id, u.email, u.name FROM projects p JOIN users u ON u.id = p.owner_id WHERE p.id = ?',
    ),
    memberRows: db.prepare<[string], MemberRow>(
      `SELECT u.id, u.email, u.name FROM project_members m JOIN users u ON u.id = m.user_id
       WHERE m.project_id = ? ORDER BY m.created_at, u.email`,
    ),
    userByEmail: db.prepare<[string, string], MemberRow>(
      'SELECT id, email, name FROM users WHERE email = ? AND id != ?',
    ),
    addMember: db.prepare<[string, string]>(
      'INSERT INTO project_members (project_id, user_id) VALUES (?, ?)',
    ),
    removeMember: db.prepare<[string, string]>(
      'DELETE FROM project_members WHERE project_id = ? AND user_id = ?',
    ),
    withAccess: db.prepare<[string, string], { id: string }>(
      `SELECT owner_id AS id FROM projects WHERE id = ? AND owner_id IS NOT NULL
       UNION SELECT user_id FROM project_members WHERE project_id = ?
       UNION SELECT id FROM users WHERE role = 'admin'`,
    ),
  };
  type Row = { project_id: string };
  const refs: Record<Exclude<ProjectRef, 'project'>, { get(id: string): Row | undefined }> = {
    session: db.prepare<[string], Row>('SELECT project_id FROM sessions WHERE id = ?'),
    workflow: db.prepare<[string], Row>('SELECT project_id FROM workflow_runs WHERE id = ?'),
    toolImage: db.prepare<[string], Row>(
      'SELECT s.project_id FROM tool_images i JOIN sessions s ON s.id = i.session_id WHERE i.id = ?',
    ),
    orchestrationRun: db.prepare<[string], Row>(
      'SELECT project_id FROM orchestration_runs WHERE id = ?',
    ),
  };
  const projectExists = db.prepare<[string], { id: string }>(
    'SELECT id FROM projects WHERE id = ?',
  );

  const toDto = (row: MemberRow, role: 'owner' | 'member'): ProjectMemberDto => ({
    userId: row.id,
    email: row.email,
    name: row.name,
    role,
  });

  return {
    level(user, projectId) {
      const project = q.owner.get(projectId);
      if (!project) return null;
      if (project.owner_id === user.id) return 'owner';
      if (q.isMember.get(projectId, user.id)) return 'shared';
      if (user.role === 'admin') return 'admin';
      return null;
    },
    projectOf(ref, id) {
      if (ref === 'project') return projectExists.get(id)?.id;
      return refs[ref].get(id)?.project_id;
    },
    setOwner(projectId, userId) {
      q.setOwner.run(userId, projectId);
      q.removeMember.run(projectId, userId);
    },
    members(projectId) {
      const owner = q.ownerRow.get(projectId);
      return [
        ...(owner ? [toDto(owner, 'owner')] : []),
        ...q.memberRows.all(projectId).map((row) => toDto(row, 'member')),
      ];
    },
    addMember(projectId, email) {
      const user = q.userByEmail.get(email.trim().toLowerCase(), OWNER_USER_ID);
      if (!user) throw new MemberError('user_not_found', 'no such user');
      const owner = q.owner.get(projectId)?.owner_id;
      if (owner === user.id || q.isMember.get(projectId, user.id)) {
        throw new MemberError('already_member', 'already has access');
      }
      q.addMember.run(projectId, user.id);
      return toDto(user, 'member');
    },
    removeMember(projectId, userId) {
      if (!q.isMember.get(projectId, userId)) throw new MemberError('not_member', 'not a member');
      q.removeMember.run(projectId, userId);
    },
    usersWithAccess: (projectId) => q.withAccess.all(projectId, projectId).map((row) => row.id),
  };
}

/**
 * Who may call a route. 'none': public or a login route (registerAuth decides); 'user': anyone
 * logged in; 'admin': admins only; otherwise a project named by a path parameter, to use it or
 * (manage) to change, archive or share it.
 */
export type RoutePolicy =
  'none' | 'user' | 'admin' | { ref: ProjectRef; param?: string; manage?: true };

const use = (ref: ProjectRef): RoutePolicy => ({ ref });
const manage: RoutePolicy = { ref: 'project', manage: true };

/**
 * Every /api route and its policy, in one place. A route that is not here makes the server fail
 * on start: nothing is reachable by forgetting to write who may call it.
 */
export const ROUTE_POLICIES: Readonly<Record<string, RoutePolicy>> = {
  'GET /api/health': 'none',
  'POST /api/auth/login': 'none',
  'POST /api/auth/email/code': 'none',
  'POST /api/auth/email/login': 'none',
  'GET /api/auth/me': 'user',
  'POST /api/auth/logout': 'user',
  'GET /api/status': 'user',
  'GET /api/claude/session': 'admin',
  'POST /api/claude/login': 'admin',
  'GET /api/cursor/session': 'admin',
  'PUT /api/cursor/key': 'admin',
  'POST /api/cursor/login': 'admin',
  'DELETE /api/cursor/login': 'admin',
  'DELETE /api/cursor/account': 'admin',
  'DELETE /api/cursor/key': 'admin',
  'GET /api/coolify/connection': 'admin',
  'PUT /api/coolify/connection': 'admin',
  'DELETE /api/coolify/connection': 'admin',
  'GET /api/coolify/options': 'admin',
  'POST /api/projects/:id/coolify/proposal': 'admin',
  'POST /api/projects/:id/coolify/provision': 'admin',
  'POST /api/claude/login/code': 'admin',
  'DELETE /api/claude/login': 'admin',
  'DELETE /api/claude/token': 'admin',

  'GET /api/users': 'admin',
  'POST /api/users': 'admin',
  'PATCH /api/users/:id': 'admin',
  'DELETE /api/users/:id': 'admin',

  'GET /api/projects': 'user',
  'POST /api/projects': 'user',
  'PATCH /api/projects/:id': manage,
  'DELETE /api/projects/:id': manage,
  'POST /api/projects/:id/purge': manage,
  'POST /api/projects/:id/repos': manage,
  'PATCH /api/projects/:id/repos/:repoId': manage,
  'DELETE /api/projects/:id/repos/:repoId': manage,
  'GET /api/projects/:id/members': use('project'),
  'POST /api/projects/:id/members': manage,
  'DELETE /api/projects/:id/members/:userId': manage,

  'GET /api/projects/:id/diff': use('project'),
  'GET /api/projects/:id/diff/file': use('project'),
  'GET /api/projects/:id/files': use('project'),
  'GET /api/projects/:id/files/content': use('project'),
  'GET /api/projects/:id/files/download': use('project'),
  'PUT /api/projects/:id/files/content': use('project'),
  'POST /api/projects/:id/files': use('project'),
  'PATCH /api/projects/:id/files': use('project'),
  'DELETE /api/projects/:id/files': use('project'),
  'POST /api/projects/:id/discard': use('project'),
  'POST /api/projects/:id/publish': use('project'),
  'POST /api/projects/:id/sync': use('project'),
  // The git menu of the Changes tab (F42): anyone with the project, as with Publish.
  'GET /api/projects/:id/git': use('project'),
  'POST /api/projects/:id/git': use('project'),
  'GET /api/projects/:id/publishes': use('project'),
  'POST /api/projects/:id/publishes/:publishId/rollback': use('project'),
  'POST /api/projects/:id/publish/suggestion': use('project'),
  'GET /api/projects/:id/deploy': use('project'),
  // What the AIs should know about the project (F39): anyone reads, the owner and admins change.
  'GET /api/projects/:id/context': use('project'),
  'PUT /api/projects/:id/context': manage,
  'POST /api/projects/:id/context/proposal': manage,
  // The PostgreSQL of a project (F32). Pointing the server at an address is for admins only.
  'GET /api/projects/:id/database': use('project'),
  'PUT /api/projects/:id/database': 'admin',
  'PATCH /api/projects/:id/database': 'admin',
  'DELETE /api/projects/:id/database': 'admin',
  'POST /api/projects/:id/database/test': use('project'),
  'GET /api/projects/:id/database/tables': use('project'),
  'GET /api/projects/:id/database/table': use('project'),
  'POST /api/projects/:id/database/query': use('project'),
  'POST /api/projects/:id/database/table/row': use('project'),

  'GET /api/projects/:id/sessions': use('project'),
  'POST /api/projects/:id/sessions': use('project'),
  'PATCH /api/sessions/:id': use('session'),
  'DELETE /api/sessions/:id': use('session'),
  'GET /api/sessions/:id/messages': use('session'),
  'POST /api/sessions/:id/stop': use('session'),
  'GET /api/tool-images/:id': use('toolImage'),

  'GET /api/projects/:id/workflows': use('project'),
  'POST /api/projects/:id/workflows': use('project'),
  'GET /api/workflows/:id': use('workflow'),
  'DELETE /api/workflows/:id': use('workflow'),
  'POST /api/workflows/:id/run': use('workflow'),
  'POST /api/workflows/:id/approve': use('workflow'),
  'POST /api/workflows/:id/revise': use('workflow'),
  'GET /api/workflows/:id/artifacts/:phase': use('workflow'),

  'GET /api/agents': 'user',
  'POST /api/agents': 'admin',
  'PATCH /api/agents/:id': 'admin',
  'DELETE /api/agents/:id': 'admin',
  // Each person only reaches their own connectors (the store filters by user).
  'GET /api/connectors': 'user',
  'POST /api/connectors': 'user',
  'PATCH /api/connectors/:id': 'user',
  'DELETE /api/connectors/:id': 'user',
  'POST /api/connectors/:id/probe': 'user',
  // Saved GitHub tokens: the store filters by user too (F16).
  'GET /api/github/tokens': 'user',
  'POST /api/github/tokens': 'user',
  'PATCH /api/github/tokens/:id': 'user',
  'DELETE /api/github/tokens/:id': 'user',
  'GET /api/github/tokens/:id/repos': 'user',
  'POST /api/github/tokens/:id/repos': 'user',
  'GET /api/orchestrations': 'user',
  'POST /api/orchestrations': 'admin',
  'PATCH /api/orchestrations/:id': 'admin',
  'DELETE /api/orchestrations/:id': 'admin',
  'POST /api/projects/:id/orchestrations/:orchestrationId/run': use('project'),
  'GET /api/projects/:id/orchestration-runs': use('project'),
  'POST /api/orchestration-runs/:id/stop': use('orchestrationRun'),

  'GET /api/push/key': 'user',
  'POST /api/push/subscriptions': 'user',
  'DELETE /api/push/subscriptions': 'user',
  'POST /api/push/test': 'user',
};

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Set from ROUTE_POLICIES when the route is registered. */
    policy?: RoutePolicy;
  }
}

/** Gives each route its policy; call before any route is registered. */
export function registerRoutePolicies(app: FastifyInstance): void {
  app.addHook('onRoute', (route) => {
    if (route.config?.public === true || !route.url.startsWith('/api/')) return;
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    for (const method of methods) {
      // Fastify adds a HEAD route for each GET.
      const key = `${method === 'HEAD' ? 'GET' : method} ${route.url}`;
      const policy = ROUTE_POLICIES[key];
      if (policy === undefined) throw new Error(`no access policy for ${key}`);
      route.config = { ...route.config, policy };
    }
  });
}

export const PROJECT_HIDDEN = { error: 'project_not_found', message: 'No existe ese proyecto.' };

/**
 * Checks each request against its route's policy; registered after registerAuth, which set
 * request.user. Without `access` (tests of other routes) project policies are not checked.
 */
export function registerAccessCheck(app: FastifyInstance, access: ProjectAccess | undefined): void {
  app.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
    const policy = request.routeOptions.config.policy;
    const user = request.user;
    if (policy === undefined || policy === 'none' || user === null) return;
    if (policy === 'user') return;
    if (policy === 'admin') {
      if (user.role === 'admin') return;
      return reply
        .code(403)
        .send({ error: 'admin_only', message: 'Solo un administrador puede hacer esto.' });
    }
    if (!access) return;
    const params = (request.params ?? {}) as Record<string, string | undefined>;
    const id = params[policy.param ?? 'id'];
    if (id === undefined) throw new Error(`route ${request.routeOptions.url} has no :id`);
    const projectId = access.projectOf(policy.ref, id);
    // No such record: the route answers its own 404.
    if (projectId === undefined) return;
    const level = access.level(user, projectId);
    // Someone else's project looks like one that does not exist.
    if (level === null) return reply.code(404).send(PROJECT_HIDDEN);
    if (policy.manage && level === 'shared') {
      return reply.code(403).send({
        error: 'owner_only',
        message: 'Solo el dueño del proyecto o un administrador puede hacer esto.',
      });
    }
  });
}
