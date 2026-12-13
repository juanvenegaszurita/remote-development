import { mkdtemp, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export const TOKEN_ENV = 'DEVPOD_GIT_TOKEN';

/** Installed by the image, root-owned; see deploy/git-askpass.sh. */
export const SYSTEM_ASKPASS = '/usr/local/libexec/devpod/git-askpass';

// Same script as deploy/git-askpass.sh (a test keeps them equal). It holds no secret.
export const ASKPASS_SCRIPT = `#!/bin/sh
# GIT_ASKPASS for the clone, fetch and push the server runs with a project token.
# It holds no secret: it echoes the token from that one git process's environment.
# Installed root-owned (0755) so the user that runs \`claude\` cannot replace it.
case "$1" in
  Username*) echo "x-access-token" ;;
  *) printf '%s\\n' "$${TOKEN_ENV}" ;;
esac
`;

export interface Askpass {
  path: string;
  /** False when it lives somewhere the `claude` user could rewrite it (dev and tests). */
  trusted: boolean;
}

/** Root-owned and writable by nobody else, the file and its folder. */
async function rootOnly(path: string): Promise<boolean> {
  try {
    for (const p of [path, dirname(path)]) {
      const s = await stat(p);
      if (s.uid !== 0 || (s.mode & 0o022) !== 0) return false;
    }
    return true;
  } catch {
    return false;
  }
}

let cached: Promise<Askpass> | undefined;

/**
 * The GIT_ASKPASS helper. In the image it is the root-owned system script: the server and
 * `claude` run as the same user, and a script that user can rewrite would hand the next
 * token to whatever replaced it. Elsewhere it falls back to a private temp copy.
 */
export function resolveAskpass(systemPath: string = SYSTEM_ASKPASS): Promise<Askpass> {
  const make = async (): Promise<Askpass> => {
    if (await rootOnly(systemPath)) return { path: systemPath, trusted: true };
    const dir = await mkdtemp(join(tmpdir(), 'devpod-askpass-'));
    const path = join(dir, 'askpass.sh');
    await writeFile(path, ASKPASS_SCRIPT, { mode: 0o700 });
    return { path, trusted: false };
  };
  if (systemPath !== SYSTEM_ASKPASS) return make();
  cached ??= make();
  return cached;
}

/** Path of the GIT_ASKPASS helper. */
export async function askpassScript(): Promise<string> {
  return (await resolveAskpass()).path;
}

/**
 * Environment for a single git command that needs the project token (clone, fetch, push).
 * The token lives only in this child's environment, never in a URL or in .git/config.
 */
export async function tokenEnv(token: string): Promise<NodeJS.ProcessEnv> {
  return { GIT_ASKPASS: await askpassScript(), [TOKEN_ENV]: token };
}
