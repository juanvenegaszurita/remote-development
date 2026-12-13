import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const TOKEN_ENV = 'DEVPOD_GIT_TOKEN';

// The script holds no secret: it echoes the token from the git process environment.
const SCRIPT = `#!/bin/sh
case "$1" in
  Username*) echo "x-access-token" ;;
  *) printf '%s\\n' "$${TOKEN_ENV}" ;;
esac
`;

let scriptPath: Promise<string> | undefined;

/** Path of the GIT_ASKPASS helper, written once per process in a private temp folder. */
export function askpassScript(): Promise<string> {
  scriptPath ??= (async () => {
    const dir = await mkdtemp(join(tmpdir(), 'devpod-askpass-'));
    const path = join(dir, 'askpass.sh');
    await writeFile(path, SCRIPT, { mode: 0o700 });
    return path;
  })();
  return scriptPath;
}

/**
 * Environment for a single git command that needs the project token (clone, fetch, push).
 * The token lives only in this child's environment, never in a URL or in .git/config.
 */
export async function tokenEnv(token: string): Promise<NodeJS.ProcessEnv> {
  return { GIT_ASKPASS: await askpassScript(), [TOKEN_ENV]: token };
}
