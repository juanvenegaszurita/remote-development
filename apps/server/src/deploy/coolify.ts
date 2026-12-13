import { z } from 'zod';

/**
 * Read-only client of the Coolify v4 API (`/api/v1`), checked against Coolify's source:
 * - `GET /deployments/applications/{uuid}?take=1` answers `{ count, deployments }`, newest first;
 *   a deployment's status is queued, in_progress, finished, failed, cancelled-by-user or skipped.
 * - `GET /applications/{uuid}` has `fqdn`, the app's URLs separated by commas (not redacted for
 *   a read token).
 * The token only goes in the Authorization header of these requests; redirects are refused so it
 * is never sent anywhere else, and it never appears in errors.
 */

export type CoolifyErrorCode = 'not_found' | 'unauthorized' | 'unreachable' | 'bad_response';

export class CoolifyError extends Error {
  constructor(
    readonly code: CoolifyErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'CoolifyError';
  }
}

export interface CoolifyDeployment {
  status: string;
  commit: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface CoolifyClient {
  latestDeployment(appUuid: string): Promise<CoolifyDeployment | null>;
  /** First http(s) URL of the app, or null. */
  appUrl(appUuid: string): Promise<string | null>;
}

export interface CoolifyOptions {
  /** Coolify's address, e.g. https://coolify.example.com (with or without /api/v1). */
  baseUrl: string;
  token: string;
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
}

const UUID = /^[A-Za-z0-9_-]{1,64}$/;

const deploymentsSchema = z.object({
  deployments: z.array(
    z.object({
      status: z.string(),
      commit: z.string().nullish(),
      updated_at: z.string().nullish(),
      created_at: z.string().nullish(),
    }),
  ),
});

const applicationSchema = z.object({ fqdn: z.string().nullish() });

/** Normalizes the configured address to its `/api/v1` root (no trailing slash). */
export function coolifyApiRoot(baseUrl: string): string {
  const url = new URL(baseUrl);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('COOLIFY_API_URL must be an http(s) URL');
  }
  url.search = '';
  url.hash = '';
  const path = url.pathname.replace(/\/+$/, '').replace(/\/api\/v1$/, '');
  return `${url.origin}${path}/api/v1`;
}

/** First URL of a comma-separated `fqdn` that is plain http(s); anything else is dropped. */
export function firstHttpUrl(fqdn: string | null | undefined): string | null {
  for (const part of (fqdn ?? '').split(',')) {
    const candidate = part.trim();
    if (candidate === '') continue;
    try {
      const url = new URL(candidate);
      if (
        (url.protocol === 'https:' || url.protocol === 'http:') &&
        url.username === '' &&
        url.password === ''
      ) {
        return url.href;
      }
    } catch {
      // Not a URL: try the next one.
    }
  }
  return null;
}

export function createCoolifyClient(options: CoolifyOptions): CoolifyClient {
  const root = coolifyApiRoot(options.baseUrl);
  const doFetch = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;

  async function get(path: string): Promise<unknown> {
    let res: Response;
    try {
      res = await doFetch(`${root}${path}`, {
        headers: { authorization: `Bearer ${options.token}`, accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new CoolifyError('unreachable', 'Coolify did not answer');
    }
    if (res.status === 404) throw new CoolifyError('not_found', 'Coolify app not found');
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      throw new CoolifyError('unauthorized', `Coolify refused the token (${res.status})`);
    }
    if (!res.ok) throw new CoolifyError('unreachable', `Coolify answered ${res.status}`);
    try {
      return await res.json();
    } catch {
      throw new CoolifyError('bad_response', 'Coolify answered something that is not JSON');
    }
  }

  function app(uuid: string): string {
    if (!UUID.test(uuid)) throw new CoolifyError('not_found', 'invalid Coolify app uuid');
    return encodeURIComponent(uuid);
  }

  return {
    async latestDeployment(appUuid) {
      const parsed = deploymentsSchema.safeParse(
        await get(`/deployments/applications/${app(appUuid)}?skip=0&take=1`),
      );
      if (!parsed.success) throw new CoolifyError('bad_response', 'unexpected deployments shape');
      const latest = parsed.data.deployments[0];
      if (!latest) return null;
      return {
        status: latest.status,
        commit: latest.commit ?? null,
        createdAt: latest.created_at ?? null,
        updatedAt: latest.updated_at ?? latest.created_at ?? null,
      };
    },
    async appUrl(appUuid) {
      const parsed = applicationSchema.safeParse(await get(`/applications/${app(appUuid)}`));
      if (!parsed.success) throw new CoolifyError('bad_response', 'unexpected application shape');
      return firstHttpUrl(parsed.data.fqdn);
    },
  };
}
