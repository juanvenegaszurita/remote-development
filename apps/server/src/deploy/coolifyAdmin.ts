import { z } from 'zod';
import type { CoolifyOptions, DatabaseType } from '@devpod/shared';
import { redact } from '../git/exec.js';
import { coolifyApiRoot } from './coolify.js';

/**
 * Client of the Coolify v4 API that creates things (F20). It is written from the shapes of
 * Coolify's API as known when it was written; they could not be checked against a Coolify
 * instance here. So the answers are read leniently, what is sent is the minimum, and every error
 * of Coolify (it lists the fields it refuses) is passed on in the message.
 *
 * It only creates and starts: nothing here edits or deletes what already exists. The token goes
 * only in the Authorization header; redirects are refused so it is never sent anywhere else, and
 * it never appears in an error.
 */

export class CoolifyApiError extends Error {
  override name = 'CoolifyApiError';
  constructor(
    readonly status: number | null,
    message: string,
  ) {
    super(message);
  }
}

export interface NewApplication {
  kind: 'private-github-app' | 'private-deploy-key';
  /** GitHub App uuid or the uuid of the private key in Coolify, by `kind`. */
  sourceUuid: string;
  projectUuid: string;
  serverUuid: string;
  environment: string;
  /** `owner/repo` for a GitHub App; `git@github.com:owner/repo.git` for a deploy key. */
  gitRepository: string;
  branch: string;
  buildPack: string;
  port: string;
  baseDirectory: string;
  /** Only when it is not Coolify's default (F24). */
  dockerfileLocation?: string | undefined;
  dockerComposeLocation?: string | undefined;
  name: string;
  domain?: string | undefined;
}

export interface CoolifyAdmin {
  /** The connection works and can see the servers: how many. */
  check(): Promise<{ servers: number }>;
  options(): Promise<CoolifyOptions>;
  createProject(name: string): Promise<string>;
  environments(projectUuid: string): Promise<string[]>;
  createEnvironment(projectUuid: string, name: string): Promise<void>;
  createPrivateKey(name: string, privateKey: string): Promise<string>;
  createApplication(app: NewApplication): Promise<string>;
  setEnv(appUuid: string, env: { key: string; value: string; buildTime: boolean }): Promise<void>;
  createDatabase(
    type: DatabaseType,
    db: { projectUuid: string; serverUuid: string; environment: string; name: string },
  ): Promise<string>;
  /** Connection URL inside Coolify's network, or null when Coolify does not show it. */
  databaseUrl(uuid: string): Promise<string | null>;
  startDatabase(uuid: string): Promise<void>;
  /** Asks Coolify to build and deploy the app now. */
  deploy(appUuid: string): Promise<void>;
  /**
   * Makes the app build a given commit of its branch (`git_commit_sha`), or the newest again
   * with "HEAD" (F30). It only changes the setting: `deploy` builds it.
   */
  pinCommit(appUuid: string, commit: string): Promise<void>;
  /** The app's first URL, or null. */
  appFqdn(appUuid: string): Promise<string | null>;
}

const uuidOf = z.object({ uuid: z.string().min(1) }).passthrough();

const serverSchema = z
  .object({
    uuid: z.string(),
    name: z.string(),
    is_reachable: z.boolean().nullish(),
    settings: z.object({ is_reachable: z.boolean().nullish() }).passthrough().nullish(),
  })
  .passthrough();

const projectSchema = z
  .object({
    uuid: z.string(),
    name: z.string(),
    environments: z.array(z.object({ name: z.string() }).passthrough()).nullish(),
  })
  .passthrough();

const githubAppSchema = z
  .object({ uuid: z.string(), name: z.string(), organization: z.string().nullish() })
  .passthrough();

export interface CoolifyAdminOptions {
  baseUrl: string;
  token: string;
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
}

export function createCoolifyAdmin(options: CoolifyAdminOptions): CoolifyAdmin {
  const root = coolifyApiRoot(options.baseUrl);
  const doFetch = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 30_000;

  async function call(method: string, path: string, body?: object): Promise<unknown> {
    let res: Response;
    try {
      res = await doFetch(`${root}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${options.token}`,
          accept: 'application/json',
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new CoolifyApiError(null, 'Coolify no respondió. Revisa su dirección.');
    }
    const text = await res.text();
    let json: unknown;
    try {
      json = text === '' ? undefined : JSON.parse(text);
    } catch {
      json = undefined;
    }
    if (!res.ok) throw new CoolifyApiError(res.status, describeFailure(res.status, json, text));
    return json;
  }

  /** What Coolify said, with the token taken out, short enough to show. */
  function describeFailure(status: number, json: unknown, text: string): string {
    const body = (typeof json === 'object' && json !== null ? json : {}) as {
      message?: unknown;
      errors?: unknown;
    };
    const parts: string[] = [];
    if (typeof body.message === 'string') parts.push(body.message);
    if (typeof body.errors === 'object' && body.errors !== null) {
      for (const [field, messages] of Object.entries(body.errors)) {
        parts.push(`${field}: ${Array.isArray(messages) ? messages.join(', ') : String(messages)}`);
      }
    }
    const reason =
      parts.length > 0
        ? parts.join(' · ')
        : status === 401 || status === 403
          ? 'el token no tiene permiso para esto'
          : text.slice(0, 200) || 'sin detalle';
    return redact(`Coolify respondió ${status}: ${reason}`, [options.token]).slice(0, 600);
  }

  const list = async <T extends z.ZodType>(path: string, item: T): Promise<z.infer<T>[]> => {
    const parsed = z.array(item).safeParse(await call('GET', path));
    if (!parsed.success)
      throw new CoolifyApiError(null, `Coolify respondió algo inesperado en ${path}`);
    return parsed.data;
  };

  const created = async (method: string, path: string, body: object): Promise<string> => {
    const parsed = uuidOf.safeParse(await call(method, path, body));
    if (!parsed.success)
      throw new CoolifyApiError(null, `Coolify no devolvió el uuid de lo creado (${path})`);
    return parsed.data.uuid;
  };

  const id = (value: string): string => {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(value)) throw new CoolifyApiError(null, 'uuid inválido');
    return encodeURIComponent(value);
  };

  return {
    async check() {
      const servers = await list('/servers', serverSchema);
      return { servers: servers.length };
    },

    async options() {
      const [servers, projects] = await Promise.all([
        list('/servers', serverSchema),
        list('/projects', projectSchema),
      ]);
      // A Coolify without GitHub Apps (or an older one) answers 404/403: not an error here.
      const githubApps = await list('/github-apps', githubAppSchema).catch((error: unknown) => {
        if (error instanceof CoolifyApiError && error.status !== null && error.status < 500) {
          return [];
        }
        throw error;
      });
      const withEnvironments = await Promise.all(
        projects.map(async (project) => {
          if (project.environments) return project;
          const full = projectSchema.safeParse(await call('GET', `/projects/${id(project.uuid)}`));
          return full.success ? full.data : project;
        }),
      );
      return {
        servers: servers.map((s) => ({
          uuid: s.uuid,
          name: s.name,
          reachable: s.is_reachable ?? s.settings?.is_reachable ?? true,
        })),
        projects: withEnvironments.map((p) => ({
          uuid: p.uuid,
          name: p.name,
          environments: (p.environments ?? []).map((e) => e.name),
        })),
        githubApps: githubApps.map((a) => ({
          uuid: a.uuid,
          name: a.name,
          organization: a.organization ?? null,
        })),
      };
    },

    createProject: (name) => created('POST', '/projects', { name }),

    async environments(projectUuid) {
      const project = projectSchema.safeParse(await call('GET', `/projects/${id(projectUuid)}`));
      return project.success ? (project.data.environments ?? []).map((e) => e.name) : [];
    },

    async createEnvironment(projectUuid, name) {
      await call('POST', `/projects/${id(projectUuid)}/environments`, { name });
    },

    createPrivateKey: (name, privateKey) =>
      created('POST', '/security/keys', { name, private_key: privateKey }),

    createApplication(app) {
      const body = {
        project_uuid: app.projectUuid,
        server_uuid: app.serverUuid,
        environment_name: app.environment,
        git_repository: app.gitRepository,
        git_branch: app.branch,
        build_pack: app.buildPack,
        ports_exposes: app.port,
        base_directory: app.baseDirectory,
        ...(app.dockerfileLocation ? { dockerfile_location: app.dockerfileLocation } : {}),
        ...(app.dockerComposeLocation
          ? { docker_compose_location: app.dockerComposeLocation }
          : {}),
        name: app.name,
        instant_deploy: false,
        ...(app.domain ? { domains: app.domain } : {}),
        ...(app.kind === 'private-github-app'
          ? { github_app_uuid: app.sourceUuid }
          : { private_key_uuid: app.sourceUuid }),
      };
      return created('POST', `/applications/${app.kind}`, body);
    },

    async setEnv(appUuid, env) {
      await call('POST', `/applications/${id(appUuid)}/envs`, {
        key: env.key,
        value: env.value,
        ...(env.buildTime ? { is_build_time: true } : {}),
      });
    },

    createDatabase: (type, db) =>
      created('POST', `/databases/${type}`, {
        project_uuid: db.projectUuid,
        server_uuid: db.serverUuid,
        environment_name: db.environment,
        name: db.name,
        instant_deploy: false,
      }),

    async databaseUrl(uuid) {
      const body = (await call('GET', `/databases/${id(uuid)}`)) as { internal_db_url?: unknown };
      const url = body?.internal_db_url;
      // A token without read:sensitive gets the password hidden: a URL like that is useless.
      return typeof url === 'string' && url !== '' && !/redacted|\*{3,}/i.test(url) ? url : null;
    },

    async startDatabase(uuid) {
      await call('GET', `/databases/${id(uuid)}/start`);
    },

    async deploy(appUuid) {
      await call('GET', `/deploy?uuid=${id(appUuid)}&force=false`);
    },

    async pinCommit(appUuid, commit) {
      if (!/^(HEAD|[0-9a-f]{7,64})$/i.test(commit))
        throw new CoolifyApiError(null, 'Commit inválido.');
      await call('PATCH', `/applications/${id(appUuid)}`, { git_commit_sha: commit });
    },

    async appFqdn(appUuid) {
      const body = (await call('GET', `/applications/${id(appUuid)}`)) as { fqdn?: unknown };
      return typeof body?.fqdn === 'string' && body.fqdn !== '' ? body.fqdn : null;
    },
  };
}
