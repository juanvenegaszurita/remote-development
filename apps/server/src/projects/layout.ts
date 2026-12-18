import { mkdir, readdir, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * A project folder holding one repo (the repo is the folder) becomes a plain folder with that
 * repo in a subfolder (F18). The move is written so that an interruption can be finished:
 * everything goes to a staging folder whose name carries the target folder, and only then the
 * staging folder takes its final name.
 */
export const CONVERT_PREFIX = '.devpod-convert-';

const stagingName = (folder: string) => `${CONVERT_PREFIX}${folder}`;

async function exists(path: string): Promise<boolean> {
  return (await stat(path).catch(() => null)) !== null;
}

/**
 * Moves everything in `dir` (the `.git` folder included) into `dir/<folder>`, except the
 * folders in `keep` (other repos already in their place). Safe to call again after a crash.
 * `dir` must be the real project folder: the caller got it from ProjectPaths.
 */
export async function moveIntoFolder(
  dir: string,
  folder: string,
  keep: readonly string[],
): Promise<void> {
  const staging = join(dir, stagingName(folder));
  const target = join(dir, folder);
  // Finished already: the staging folder is gone and the repo is where it belongs.
  if (!(await exists(staging)) && (await exists(join(target, '.git')))) return;
  await mkdir(staging, { recursive: true });
  for (const entry of await readdir(dir)) {
    if (entry === stagingName(folder) || keep.includes(entry)) continue;
    await rename(join(dir, entry), join(staging, entry));
  }
  await rename(staging, target);
}

/** The folder a move was left half done for, if any (the repo of that name is incomplete). */
export async function interruptedMove(dir: string): Promise<string | null> {
  const entries = await readdir(dir).catch(() => []);
  const staging = entries.find((entry) => entry.startsWith(CONVERT_PREFIX));
  return staging === undefined ? null : staging.slice(CONVERT_PREFIX.length);
}
