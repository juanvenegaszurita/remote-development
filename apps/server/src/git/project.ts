import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { GitError, runGit, runGitCapped, type GitRunOptions } from './exec.js';

/**
 * Settings of the project's own config that could run a program or touch another place,
 * turned off for every git the server runs on a project folder. Command-line -c wins over
 * the repo config, which Claude can edit.
 */
const FIXED_OVERRIDES = [
  'commit.gpgSign=false',
  'tag.gpgSign=false',
  'submodule.recurse=false',
  'gc.auto=0',
  'maintenance.auto=false',
  'core.pager=cat',
  'diff.external=',
] as const;

export class UnsafeRepoError extends Error {
  override name = 'UnsafeRepoError';
}

export interface ProjectGit {
  run(
    args: readonly string[],
    options?: Pick<GitRunOptions, 'okExitCodes' | 'maxBuffer' | 'timeoutMs'>,
  ): Promise<string>;
  capped(
    args: readonly string[],
    options: { limitBytes: number; okExitCodes?: readonly number[] },
  ): Promise<{ stdout: string; truncated: boolean }>;
}

/** Filter drivers the repo config declares (reading config runs nothing). */
async function filterDrivers(dir: string, env: Record<string, string>): Promise<string[]> {
  const output = await runGit(
    ['config', '--includes', '--name-only', '--get-regexp', '^filter\\.'],
    { cwd: dir, env, okExitCodes: [1] },
  );
  const names = new Set<string>();
  for (const key of output.split('\n')) {
    if (key === '') continue;
    const driver = key.slice('filter.'.length, key.lastIndexOf('.'));
    // A name -c cannot spell cannot be turned off: refuse the repo instead.
    if (driver === '' || driver.includes('=') || /[\r\n]/.test(driver)) {
      throw new UnsafeRepoError('the project git config declares a filter that cannot be disabled');
    }
    names.add(driver);
  }
  return [...names];
}

/**
 * Git for one project folder, from the server. Opened right before use, inside the
 * project's queue slot (no process of Claude is running then):
 * - .git must be a real folder: a gitfile or a symlink could point at another repository.
 * - GIT_DIR and GIT_WORK_TREE are fixed: core.worktree cannot move the work elsewhere.
 * - Every clean/smudge filter the config declares is disabled (git diff runs them).
 */
export async function openProjectGit(dir: string): Promise<ProjectGit> {
  const gitDir = join(dir, '.git');
  const info = await lstat(gitDir).catch(() => null);
  if (!info?.isDirectory()) throw new UnsafeRepoError('.git is not a folder');
  const env = { GIT_DIR: gitDir, GIT_WORK_TREE: dir };
  const overrides = [
    ...FIXED_OVERRIDES,
    ...(await filterDrivers(dir, env)).flatMap((driver) => [
      `filter.${driver}.clean=`,
      `filter.${driver}.smudge=`,
      `filter.${driver}.process=`,
      `filter.${driver}.required=false`,
    ]),
  ].flatMap((setting) => ['-c', setting]);

  return {
    run: (args, options = {}) => runGit([...overrides, ...args], { ...options, cwd: dir, env }),
    capped: (args, options) => runGitCapped([...overrides, ...args], { ...options, cwd: dir, env }),
  };
}

export { GitError };
