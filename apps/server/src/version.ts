import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** What a build says about itself when it has no `version.json`: `npm run dev`, and tests. */
export const DEV_VERSION = 'dev';

/** The versions this server runs and serves (F36). The web and the server go on their own. */
export interface AppVersions {
  /** Of the PWA this server serves: the one the browser must be running. */
  web: string;
  server: string;
  commit: string;
  builtAt: string | null;
}

export const DEV_VERSIONS: AppVersions = {
  web: DEV_VERSION,
  server: DEV_VERSION,
  commit: 'unknown',
  builtAt: null,
};

interface Stamp {
  version: string;
  commit: string;
  builtAt: string | null;
}

/** The `version.json` of a build (scripts/stamp-version.mjs), or null if it is not there or odd. */
function readStamp(dir: string): Stamp | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(join(dir, 'version.json'), 'utf8'));
    if (typeof raw !== 'object' || raw === null) return null;
    const { version, commit, builtAt } = raw as Record<string, unknown>;
    if (typeof version !== 'string' || !/^[0-9A-Za-z.+-]{1,64}$/.test(version)) return null;
    return {
      version,
      commit: typeof commit === 'string' && /^[0-9a-f]{7,40}$/i.test(commit) ? commit : 'unknown',
      builtAt: typeof builtAt === 'string' ? builtAt : null,
    };
  } catch {
    return null;
  }
}

/**
 * Reads the stamps of the two builds once, at startup. Without a stamp the version is "dev",
 * and a "dev" web is never enforced on the browsers (there is nothing to compare with).
 */
export function loadVersions(options: { webDist: string; serverDir?: string }): AppVersions {
  const web = readStamp(options.webDist);
  const server = readStamp(options.serverDir ?? dirname(fileURLToPath(import.meta.url)));
  return {
    web: web?.version ?? DEV_VERSION,
    server: server?.version ?? DEV_VERSION,
    commit: server?.commit ?? web?.commit ?? 'unknown',
    builtAt: server?.builtAt ?? web?.builtAt ?? null,
  };
}
