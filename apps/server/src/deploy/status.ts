import type { Database } from 'better-sqlite3';
import { MAIN_REPO_ID, type DeployState, type DeployStatus } from '@devpod/shared';
import { CoolifyError, type CoolifyClient, type CoolifyDeployment } from './coolify.js';

export class DeployError extends Error {
  constructor(readonly code: 'project_not_found') {
    super(code);
    this.name = 'DeployError';
  }
}

export interface DeployServiceOptions {
  db: Database;
  /** Without it (no COOLIFY_API_URL/TOKEN) every project is `unconfigured`. */
  /** A function when the connection can change while the server runs (F20). */
  coolify?: CoolifyClient | (() => CoolifyClient | undefined) | undefined;
  /** Every change of a watched project's status (the server broadcasts `deploy_status`). */
  onStatus?: (projectId: string, status: DeployStatus) => void;
  onError?: (error: unknown, projectId: string) => void;
  pollMs?: number;
  /** How long a publish may wait for Coolify to start its deploy before the watch gives up. */
  pickupMs?: number;
  /** Longest watch of one publish. */
  maxMs?: number;
  /** Requests from several screens within this time share one answer from Coolify. */
  cacheMs?: number;
  now?: () => number;
}

/**
 * Each repo of a project has its own Coolify app (F5): statuses, watches and the cache are
 * per repo. Without a repo, the principal's.
 */
export interface DeployService {
  get(projectId: string, repo?: string): Promise<DeployStatus>;
  /** After a publish: poll Coolify until the deploy of `commit` ends, announcing each change. */
  watch(projectId: string, commit: string, repo?: string): void;
  /** A Coolify app of the project changed: drop its watches and cached statuses. */
  forget(projectId: string, repo?: string): void;
  close(): void;
}

/** Coolify's deployment statuses (app/Enums/ApplicationDeploymentStatus.php). */
export function deployStateOf(status: string): DeployState {
  switch (status) {
    case 'queued':
    case 'in_progress':
      return 'building';
    case 'finished':
    case 'skipped': // nothing new to build: the previous deploy keeps running
      return 'running';
    case 'failed':
    case 'cancelled-by-user':
      return 'failed';
    default:
      return 'unknown';
  }
}

const COOLIFY_MESSAGES: Record<CoolifyError['code'], string> = {
  not_found: 'Coolify no encuentra la app de este proyecto. Revisa su UUID.',
  unauthorized: 'Coolify rechazó el token de la API (COOLIFY_API_TOKEN).',
  unreachable: 'No se pudo consultar a Coolify. Se reintentará.',
  bad_response: 'Coolify respondió algo inesperado.',
};

/** Deploy clock skew allowance when Coolify does not report the commit of a deploy. */
const SKEW_MS = 60_000;

interface Watch {
  commit: string;
  startedAt: number;
  timer: NodeJS.Timeout | undefined;
  last: string;
}

interface Measured {
  status: DeployStatus;
  /** The deploy shown is the watched publish's own. */
  matched: boolean;
}

function sameCommit(a: string | null, b: string): boolean {
  if (a === null || !/^[0-9a-f]{7,64}$/i.test(a)) return false;
  return b.toLowerCase().startsWith(a.toLowerCase()) || a.toLowerCase().startsWith(b.toLowerCase());
}

function status(
  state: DeployState,
  fields: Partial<Omit<DeployStatus, 'state'>> = {},
): DeployStatus {
  return { state, url: null, commit: null, updatedAt: null, message: null, ...fields };
}

export function createDeployService(options: DeployServiceOptions): DeployService {
  const { db } = options;
  const clientNow = (): CoolifyClient | undefined =>
    typeof options.coolify === 'function' ? options.coolify() : options.coolify;
  const pollMs = options.pollMs ?? 5_000;
  const pickupMs = options.pickupMs ?? 3 * 60_000;
  const maxMs = options.maxMs ?? 20 * 60_000;
  const cacheMs = options.cacheMs ?? 2_000;
  const now = options.now ?? Date.now;
  const watches = new Map<string, Watch>();
  const cache = new Map<string, { at: number; value: Promise<Measured> }>();
  let closed = false;

  const principalApp = db.prepare<[string], { coolify_app_uuid: string | null }>(
    "SELECT coolify_app_uuid FROM projects WHERE id = ? AND status != 'archived'",
  );
  const repoApp = db.prepare<[string, string], { coolify_app_uuid: string | null }>(
    `SELECT r.coolify_app_uuid FROM project_repos r JOIN projects p ON p.id = r.project_id
     WHERE r.project_id = ? AND r.id = ? AND r.status != 'removed' AND p.status != 'archived'`,
  );
  const savePublishState = db.prepare(
    `UPDATE publishes SET deploy_status = ?
     WHERE project_id = ? AND repo_id IS ? AND commit_sha = ? AND status = 'pushed'`,
  );
  /** Watches and cache entries are per repo of a project. */
  const keyOf = (projectId: string, repo: string) => `${projectId}\0${repo}`;
  const partsOf = (key: string) => {
    const [projectId = '', repo = MAIN_REPO_ID] = key.split('\0');
    return { projectId, repo };
  };
  const appUuidOf = (projectId: string, repo: string) =>
    repo === MAIN_REPO_ID ? principalApp.get(projectId) : repoApp.get(projectId, repo);
  /** The principal's status looks as it did before workspaces; the others say their repo. */
  const tagged = (value: DeployStatus, repo: string): DeployStatus =>
    repo === MAIN_REPO_ID ? value : { ...value, repo };

  /** Whether `deployment` is the one Coolify made for the watched publish. */
  function isWatched(deployment: CoolifyDeployment | null, watch: Watch): boolean {
    if (!deployment) return false;
    if (sameCommit(deployment.commit, watch.commit)) return true;
    // Some deploys report "HEAD" or no commit: then go by when it was created.
    const known = deployment.commit !== null && /^[0-9a-f]{7,64}$/i.test(deployment.commit);
    const created = deployment.createdAt === null ? NaN : Date.parse(deployment.createdAt);
    return !known && Number.isFinite(created) && created >= watch.startedAt - SKEW_MS;
  }

  async function measure(key: string, appUuid: string, client: CoolifyClient): Promise<Measured> {
    let deployment: CoolifyDeployment | null;
    let url: string | null;
    try {
      [deployment, url] = await Promise.all([
        client.latestDeployment(appUuid),
        client.appUrl(appUuid),
      ]);
    } catch (error) {
      if (!(error instanceof CoolifyError)) throw error;
      return {
        status: status('unknown', { message: COOLIFY_MESSAGES[error.code] }),
        matched: false,
      };
    }
    const watch = watches.get(key);
    if (watch && !isWatched(deployment, watch) && now() - watch.startedAt < pickupMs) {
      // Published, but Coolify has not started that deploy yet.
      return { status: status('building', { url, commit: watch.commit }), matched: false };
    }
    if (!deployment) return { status: status('none', { url }), matched: false };
    return {
      status: status(deployStateOf(deployment.status), {
        url,
        commit: deployment.commit,
        updatedAt: deployment.updatedAt,
      }),
      matched: watch !== undefined && isWatched(deployment, watch),
    };
  }

  function read(key: string, fresh: boolean): Promise<Measured> {
    const { projectId, repo } = partsOf(key);
    const row = appUuidOf(projectId, repo);
    if (!row) return Promise.reject(new DeployError('project_not_found'));
    const coolify = clientNow();
    if (!coolify) {
      return Promise.resolve({
        status: status('unconfigured', {
          message:
            'El servidor no tiene configurada la API de Coolify (COOLIFY_API_URL y COOLIFY_API_TOKEN).',
        }),
        matched: false,
      });
    }
    if (row.coolify_app_uuid === null) {
      return Promise.resolve({
        status: status('unconfigured', {
          message:
            repo === MAIN_REPO_ID
              ? 'Este proyecto no tiene una app de Coolify asociada.'
              : 'Este repo no tiene una app de Coolify asociada.',
        }),
        matched: false,
      });
    }
    const hit = cache.get(key);
    if (!fresh && hit && now() - hit.at < cacheMs) return hit.value;
    const value = measure(key, row.coolify_app_uuid, coolify);
    cache.set(key, { at: now(), value });
    value.catch(() => cache.delete(key));
    return value;
  }

  function stop(key: string, watch: Watch): void {
    clearTimeout(watch.timer);
    if (watches.get(key) === watch) watches.delete(key);
  }

  async function tick(key: string, watch: Watch): Promise<void> {
    if (closed || watches.get(key) !== watch) return;
    const { projectId, repo } = partsOf(key);
    let measured: Measured | undefined;
    try {
      measured = await read(key, true);
    } catch (error) {
      if (error instanceof DeployError) {
        // The project was archived (or the repo removed) meanwhile.
        stop(key, watch);
        return;
      }
      options.onError?.(error, projectId);
    }
    if (closed || watches.get(key) !== watch) return;
    if (measured) {
      // Saved first: a screen that reloads the history on this news reads the new state.
      const { state } = measured.status;
      if (measured.matched && (state === 'building' || state === 'running' || state === 'failed')) {
        savePublishState.run(state, projectId, repo === MAIN_REPO_ID ? null : repo, watch.commit);
      }
      const text = JSON.stringify(measured.status);
      if (text !== watch.last) {
        watch.last = text;
        options.onStatus?.(projectId, tagged(measured.status, repo));
      }
      if (measured.matched && (state === 'running' || state === 'failed')) {
        stop(key, watch);
        return;
      }
      if (!measured.matched && state !== 'unknown' && now() - watch.startedAt >= pickupMs) {
        // Coolify never started a deploy for this publish (no webhook?): show what it has.
        stop(key, watch);
        return;
      }
    }
    if (now() - watch.startedAt >= maxMs) {
      stop(key, watch);
      return;
    }
    watch.timer = setTimeout(() => void tick(key, watch), pollMs);
    watch.timer.unref();
  }

  return {
    async get(projectId, repo = MAIN_REPO_ID) {
      return tagged((await read(keyOf(projectId, repo), false)).status, repo);
    },
    watch(projectId, commit, repo = MAIN_REPO_ID) {
      if (closed || !clientNow()) return;
      const key = keyOf(projectId, repo);
      const previous = watches.get(key);
      if (previous) stop(key, previous);
      const watch: Watch = { commit, startedAt: now(), timer: undefined, last: '' };
      watches.set(key, watch);
      cache.delete(key);
      void tick(key, watch);
    },
    forget(projectId, repo) {
      const keys = new Set([...watches.keys(), ...cache.keys()]);
      for (const key of keys) {
        const parts = partsOf(key);
        if (parts.projectId !== projectId || (repo !== undefined && parts.repo !== repo)) continue;
        const watch = watches.get(key);
        if (watch) stop(key, watch);
        cache.delete(key);
      }
    },
    close() {
      closed = true;
      for (const [key, watch] of watches) stop(key, watch);
    },
  };
}
