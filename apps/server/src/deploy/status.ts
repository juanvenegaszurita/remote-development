import type { Database } from 'better-sqlite3';
import type { DeployState, DeployStatus } from '@devpod/shared';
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
  coolify?: CoolifyClient | undefined;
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

export interface DeployService {
  get(projectId: string): Promise<DeployStatus>;
  /** After a publish: poll Coolify until the deploy of `commit` ends, announcing each change. */
  watch(projectId: string, commit: string): void;
  /** The project's Coolify app changed: drop its watch and cached status. */
  forget(projectId: string): void;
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
  const { db, coolify } = options;
  const pollMs = options.pollMs ?? 5_000;
  const pickupMs = options.pickupMs ?? 3 * 60_000;
  const maxMs = options.maxMs ?? 20 * 60_000;
  const cacheMs = options.cacheMs ?? 2_000;
  const now = options.now ?? Date.now;
  const watches = new Map<string, Watch>();
  const cache = new Map<string, { at: number; value: Promise<Measured> }>();
  let closed = false;

  const appUuidOf = db.prepare<[string], { coolify_app_uuid: string | null }>(
    "SELECT coolify_app_uuid FROM projects WHERE id = ? AND status != 'archived'",
  );
  const savePublishState = db.prepare(
    `UPDATE publishes SET deploy_status = ?
     WHERE project_id = ? AND commit_sha = ? AND status = 'pushed'`,
  );

  /** Whether `deployment` is the one Coolify made for the watched publish. */
  function isWatched(deployment: CoolifyDeployment | null, watch: Watch): boolean {
    if (!deployment) return false;
    if (sameCommit(deployment.commit, watch.commit)) return true;
    // Some deploys report "HEAD" or no commit: then go by when it was created.
    const known = deployment.commit !== null && /^[0-9a-f]{7,64}$/i.test(deployment.commit);
    const created = deployment.createdAt === null ? NaN : Date.parse(deployment.createdAt);
    return !known && Number.isFinite(created) && created >= watch.startedAt - SKEW_MS;
  }

  async function measure(
    projectId: string,
    appUuid: string,
    client: CoolifyClient,
  ): Promise<Measured> {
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
    const watch = watches.get(projectId);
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

  function read(projectId: string, fresh: boolean): Promise<Measured> {
    const row = appUuidOf.get(projectId);
    if (!row) return Promise.reject(new DeployError('project_not_found'));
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
          message: 'Este proyecto no tiene una app de Coolify asociada.',
        }),
        matched: false,
      });
    }
    const hit = cache.get(projectId);
    if (!fresh && hit && now() - hit.at < cacheMs) return hit.value;
    const value = measure(projectId, row.coolify_app_uuid, coolify);
    cache.set(projectId, { at: now(), value });
    value.catch(() => cache.delete(projectId));
    return value;
  }

  function stop(projectId: string, watch: Watch): void {
    clearTimeout(watch.timer);
    if (watches.get(projectId) === watch) watches.delete(projectId);
  }

  async function tick(projectId: string, watch: Watch): Promise<void> {
    if (closed || watches.get(projectId) !== watch) return;
    let measured: Measured | undefined;
    try {
      measured = await read(projectId, true);
    } catch (error) {
      if (error instanceof DeployError) {
        // The project was archived meanwhile.
        stop(projectId, watch);
        return;
      }
      options.onError?.(error, projectId);
    }
    if (closed || watches.get(projectId) !== watch) return;
    if (measured) {
      const key = JSON.stringify(measured.status);
      if (key !== watch.last) {
        watch.last = key;
        options.onStatus?.(projectId, measured.status);
      }
      const { state } = measured.status;
      if (measured.matched && (state === 'building' || state === 'running' || state === 'failed')) {
        savePublishState.run(state, projectId, watch.commit);
      }
      if (measured.matched && (state === 'running' || state === 'failed')) {
        stop(projectId, watch);
        return;
      }
      if (!measured.matched && state !== 'unknown' && now() - watch.startedAt >= pickupMs) {
        // Coolify never started a deploy for this publish (no webhook?): show what it has.
        stop(projectId, watch);
        return;
      }
    }
    if (now() - watch.startedAt >= maxMs) {
      stop(projectId, watch);
      return;
    }
    watch.timer = setTimeout(() => void tick(projectId, watch), pollMs);
    watch.timer.unref();
  }

  return {
    async get(projectId) {
      return (await read(projectId, false)).status;
    },
    watch(projectId, commit) {
      if (closed || !coolify) return;
      const previous = watches.get(projectId);
      if (previous) stop(projectId, previous);
      const watch: Watch = { commit, startedAt: now(), timer: undefined, last: '' };
      watches.set(projectId, watch);
      cache.delete(projectId);
      void tick(projectId, watch);
    },
    forget(projectId) {
      const watch = watches.get(projectId);
      if (watch) stop(projectId, watch);
      cache.delete(projectId);
    },
    close() {
      closed = true;
      for (const [projectId, watch] of watches) stop(projectId, watch);
    },
  };
}
