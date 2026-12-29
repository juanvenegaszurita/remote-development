import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GitBranch, GitStatus } from '@devpod/shared';
import { GitError, runGit } from './exec.js';
import { openProjectGit, type ProjectGit } from './project.js';
import { validateBranch } from './publish.js';

/**
 * Git operations of the Changes menu (F42) on one repo folder. Like Publish and Traer, the
 * ones that use the network never run in the folder (its .git/config is Claude's to edit): a
 * fresh bare repo talks to GitHub, with the token only in that git's environment, and the
 * folder exchanges objects with it locally, without a token. Everything here runs inside the
 * project's queue slot (no turn of the AI is running).
 */

export type GitOpErrorCode =
  | 'repo_not_found'
  | 'repo_not_ready'
  | 'invalid_branch'
  | 'branch_not_found'
  | 'branch_exists'
  | 'branch_is_current'
  | 'not_merged'
  | 'dirty_tree'
  | 'operation_in_progress'
  | 'detached_head'
  | 'checkout_failed'
  | 'rebase_failed'
  | 'push_diverged'
  | 'push_stale'
  | 'push_rejected'
  | 'push_failed'
  | 'fetch_rejected'
  | 'fetch_failed'
  | 'nothing_to_stash'
  | 'no_stash'
  | 'stash_conflict'
  | 'nothing_to_undo'
  | 'already_pushed';

export class GitOpError extends Error {
  override name = 'GitOpError';
  constructor(
    readonly code: GitOpErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const REMOTE = 'refs/remotes/origin/';
const LOCAL = 'refs/heads/';
const PUSH_REF = 'refs/devpod/push';
const FETCH_ALL_LIMIT = 500;

async function validName(name: string): Promise<void> {
  try {
    await validateBranch(name);
  } catch {
    throw new GitOpError('invalid_branch', 'invalid branch name');
  }
}

const sha = async (project: ProjectGit, ref: string): Promise<string | null> => {
  const out = await project.run(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {
    okExitCodes: [1],
  });
  return out.trim() === '' ? null : out.trim();
};

async function pending(project: ProjectGit): Promise<boolean> {
  return (await project.run(['status', '--porcelain', '-z', '--untracked-files=all'])) !== '';
}

/** There are changes without a commit (tracked or new files). */
export async function isDirty(dir: string): Promise<boolean> {
  return pending(await openProjectGit(dir));
}

/** A rebase or a merge was left half way. */
export async function inProgress(dir: string): Promise<'clean' | 'rebasing' | 'merging'> {
  const exists = (name: string) =>
    stat(join(dir, '.git', name)).then(
      () => true,
      () => false,
    );
  if ((await exists('rebase-merge')) || (await exists('rebase-apply'))) return 'rebasing';
  if (await exists('MERGE_HEAD')) return 'merging';
  return 'clean';
}

/** The branch checked out, or null with a detached HEAD. */
export async function currentBranch(project: ProjectGit): Promise<string | null> {
  const out = await project.run(['symbolic-ref', '--quiet', '--short', 'HEAD'], {
    okExitCodes: [1],
  });
  return out.trim() === '' ? null : out.trim();
}

/**
 * A branch the person named: `name` is the local one, `origin/name` the one of GitHub. The
 * full ref is built here, so the name cannot be read as an option or as another kind of ref.
 */
export async function resolveBranch(
  project: ProjectGit,
  name: string,
): Promise<{ ref: string; commit: string; remote: boolean; short: string }> {
  const remote = name.startsWith('origin/');
  const short = remote ? name.slice('origin/'.length) : name;
  await validName(short);
  const ref = `${remote ? REMOTE : LOCAL}${short}`;
  const commit = await sha(project, ref);
  if (commit === null) throw new GitOpError('branch_not_found', `no such branch: ${name}`);
  return { ref, commit, remote, short };
}

async function count(project: ProjectGit, range: string): Promise<number> {
  return Number((await project.run(['rev-list', '--count', range])).trim());
}

/** The repo as the menu shows it. `base` is the last published commit (for undoing a commit). */
export async function gitStatus(
  dir: string,
  info: { repo: string; path: string; previewBranch: string; base: string | null },
): Promise<GitStatus> {
  const project = await openProjectGit(dir);
  const branch = await currentBranch(project);
  const head = (await sha(project, 'HEAD')) ?? '';

  const refs = await project.run([
    'for-each-ref',
    '--format=%(refname)%09%(objectname)',
    LOCAL.slice(0, -1),
    REMOTE.slice(0, -1),
  ]);
  const local = new Map<string, string>();
  const remote = new Map<string, string>();
  for (const line of refs.split('\n')) {
    const [ref, commit] = line.split('\t');
    if (!ref || !commit) continue;
    if (ref.startsWith(LOCAL)) local.set(ref.slice(LOCAL.length), commit);
    else if (ref.startsWith(REMOTE)) {
      const name = ref.slice(REMOTE.length);
      if (name !== 'HEAD') remote.set(name, commit);
    }
  }

  const branches: GitBranch[] = [];
  for (const name of new Set([...local.keys(), ...remote.keys()])) {
    const own = local.get(name);
    const theirs = remote.get(name);
    let ahead: number | null = null;
    let behind: number | null = null;
    if (own !== undefined && theirs !== undefined) {
      ahead = await count(project, `${REMOTE}${name}..${LOCAL}${name}`);
      behind = await count(project, `${LOCAL}${name}..${REMOTE}${name}`);
    }
    branches.push({
      name,
      current: name === branch,
      local: own !== undefined,
      remote: theirs !== undefined,
      commit: (own ?? theirs ?? '').slice(0, 8),
      ahead,
      behind,
    });
  }
  // The current one first, then the other local ones, then those only on GitHub; by name.
  branches.sort(
    (a, b) =>
      Number(b.current) - Number(a.current) ||
      Number(b.local) - Number(a.local) ||
      a.name.localeCompare(b.name),
  );

  const stashes = (await project.run(['stash', 'list'])).split('\n').filter((l) => l !== '').length;

  let canUndoCommit = false;
  if (head !== '' && (await sha(project, 'HEAD~1')) !== null) {
    const publishedToBase =
      info.base !== null && (await count(project, `${info.base}..HEAD`)) === 0;
    const onGitHub =
      branch !== null &&
      remote.has(branch) &&
      (await count(project, `${REMOTE}${branch}..HEAD`)) === 0;
    canUndoCommit = !publishedToBase && !onGitHub;
  }

  return {
    repo: info.repo,
    path: info.path,
    branch,
    head: head.slice(0, 8),
    previewBranch: info.previewBranch,
    dirty: await pending(project),
    state: await inProgress(dir),
    stashes,
    canUndoCommit,
    branches: branches.slice(0, FETCH_ALL_LIMIT),
  };
}

/** The operations that move HEAD need a quiet folder: no pending changes, nothing half done. */
async function mustBeQuiet(dir: string, project: ProjectGit): Promise<void> {
  if ((await inProgress(dir)) !== 'clean') {
    throw new GitOpError('operation_in_progress', 'a rebase or merge is half done');
  }
  if (await pending(project)) throw new GitOpError('dirty_tree', 'there are pending changes');
}

export async function checkoutBranch(
  dir: string,
  input: { branch: string; create?: boolean | undefined; from?: string | undefined },
): Promise<{ branch: string; created: boolean; tracked: boolean }> {
  await validName(input.branch);
  const project = await openProjectGit(dir);
  await mustBeQuiet(dir, project);
  const localExists = (await sha(project, `${LOCAL}${input.branch}`)) !== null;
  try {
    if (input.create === true) {
      if (localExists) throw new GitOpError('branch_exists', 'the branch already exists');
      const start =
        input.from === undefined ? 'HEAD' : (await resolveBranch(project, input.from)).ref;
      await project.run(['switch', '--no-track', '-c', input.branch, start]);
      return { branch: input.branch, created: true, tracked: false };
    }
    if (localExists) {
      await project.run(['switch', input.branch]);
      return { branch: input.branch, created: false, tracked: false };
    }
    // Only on GitHub: a local branch is made from it.
    const remote = await resolveBranch(project, `origin/${input.branch}`);
    await project.run(['switch', '--no-track', '-c', input.branch, remote.ref]);
    return { branch: input.branch, created: true, tracked: true };
  } catch (error) {
    if (error instanceof GitOpError) throw error;
    throw new GitOpError('checkout_failed', error instanceof GitError ? error.stderr : 'failed');
  }
}

export async function deleteBranch(
  dir: string,
  input: { branch: string; force?: boolean | undefined },
): Promise<void> {
  await validName(input.branch);
  const project = await openProjectGit(dir);
  if ((await currentBranch(project)) === input.branch) {
    throw new GitOpError('branch_is_current', 'the branch is the checked out one');
  }
  if ((await sha(project, `${LOCAL}${input.branch}`)) === null) {
    throw new GitOpError('branch_not_found', 'no such local branch');
  }
  try {
    await project.run(['branch', input.force === true ? '-D' : '-d', '--', input.branch]);
  } catch (error) {
    const detail = error instanceof GitError ? error.stderr : '';
    if (/not fully merged/i.test(detail)) {
      throw new GitOpError('not_merged', 'the branch has commits that no other branch has');
    }
    throw new GitOpError('checkout_failed', detail.slice(0, 500));
  }
}

function networkError(error: unknown): GitOpError {
  const detail = error instanceof GitError ? error.stderr : '';
  if (/not found|denied|403|401|authentication/i.test(detail)) {
    return new GitOpError('fetch_rejected', detail.slice(0, 500));
  }
  return new GitOpError('fetch_failed', detail.slice(0, 500));
}

/**
 * Reads every branch of GitHub into `refs/remotes/origin/*` of the folder, and drops the ones
 * that are gone. Nothing is merged and the current branch does not move.
 */
export async function fetchBranches(input: {
  dir: string;
  remoteUrl: string;
  token: string;
}): Promise<{ branches: number }> {
  if (input.remoteUrl.startsWith('-')) throw new GitOpError('fetch_failed', 'invalid remote');
  const clean = await mkdtemp(join(tmpdir(), 'devpod-fetch-'));
  try {
    const env = { GIT_DIR: clean };
    await runGit(['init', '--bare', '-q', clean], { cwd: clean, env });
    await runGit(['fetch', '-q', '--no-tags', input.remoteUrl, '+refs/heads/*:refs/heads/*'], {
      cwd: clean,
      env,
      token: input.token,
      timeoutMs: 5 * 60_000,
    }).catch((error: unknown) => {
      throw networkError(error);
    });
    const project = await openProjectGit(input.dir);
    await project.run([
      '-c',
      'protocol.file.allow=always',
      'fetch',
      '-q',
      '--no-tags',
      '--no-write-fetch-head',
      '--prune',
      clean,
      `+refs/heads/*:${REMOTE}*`,
    ]);
    const heads = await runGit(['for-each-ref', '--format=x', 'refs/heads'], { cwd: clean, env });
    return { branches: heads.split('\n').filter((l) => l !== '').length };
  } finally {
    await rm(clean, { recursive: true, force: true });
  }
}

export interface PushInput {
  dir: string;
  /** Credential-free remote URL from the database (never the folder's own config). */
  remoteUrl: string;
  /** The branch of GitHub that receives HEAD. */
  branch: string;
  token: string;
  force: boolean;
}

/**
 * Pushes HEAD to a branch of GitHub, from a clean repo (see the top of this file). Without
 * `force` only a fast-forward goes through. With it, `--force-with-lease`: the branch is
 * overwritten only if it is still the commit this folder last saw (`origin/<branch>`), so
 * what someone else pushed meanwhile is not lost without knowing.
 */
export async function pushBranch(
  input: PushInput,
): Promise<{ commit: string; created: boolean; forced: boolean }> {
  await validName(input.branch);
  if (input.remoteUrl.startsWith('-')) throw new GitOpError('push_failed', 'invalid remote');
  const project = await openProjectGit(input.dir);
  const head = await sha(project, 'HEAD');
  if (head === null) throw new GitOpError('push_failed', 'the repo has no commits');
  const known = await sha(project, `${REMOTE}${input.branch}`);
  await project.run(['update-ref', PUSH_REF, head]);

  const clean = await mkdtemp(join(tmpdir(), 'devpod-push-'));
  try {
    const env = { GIT_DIR: clean };
    await runGit(['init', '--bare', '-q', clean], { cwd: clean, env });
    await runGit(
      [
        '-c',
        'protocol.file.allow=always',
        'fetch',
        '-q',
        '--no-tags',
        input.dir,
        `${PUSH_REF}:refs/heads/push`,
      ],
      { cwd: clean, env },
    );
    const fetched = (await runGit(['rev-parse', 'refs/heads/push'], { cwd: clean, env })).trim();
    if (fetched !== head) throw new GitOpError('push_failed', 'fetched commit differs');

    const listed = await runGit(['ls-remote', '--heads', input.remoteUrl, input.branch], {
      cwd: clean,
      env,
      token: input.token,
      timeoutMs: 2 * 60_000,
    }).catch((error: unknown) => {
      throw networkError(error);
    });
    const exists = listed.split('\n').some((l) => l.endsWith(`\t${LOCAL}${input.branch}`));

    const force = input.force && exists;
    if (force && known === null) {
      // The branch is on GitHub but this pod never read it: forcing would be blind.
      throw new GitOpError('push_stale', 'the branch was never fetched');
    }
    const lease = force ? [`--force-with-lease=${LOCAL}${input.branch}:${known ?? ''}`] : [];
    try {
      await runGit(['push', ...lease, input.remoteUrl, `refs/heads/push:${LOCAL}${input.branch}`], {
        cwd: clean,
        env,
        token: input.token,
        timeoutMs: 5 * 60_000,
      });
    } catch (error) {
      const detail = error instanceof GitError ? error.stderr : '';
      if (/stale info/i.test(detail)) throw new GitOpError('push_stale', detail.slice(0, 500));
      if (/non-fast-forward|fetch first|\[rejected\]/i.test(detail)) {
        throw new GitOpError('push_diverged', 'the branch on GitHub has other commits');
      }
      if (/\[remote rejected\]|protected branch|denied/i.test(detail)) {
        throw new GitOpError('push_rejected', detail.slice(0, 500));
      }
      throw new GitOpError('push_failed', detail.slice(0, 500));
    }
    // GitHub's branch is now this commit: the folder knows it (the server writes it, checked).
    await project.run(['update-ref', `${REMOTE}${input.branch}`, head]);
    return { commit: head, created: !exists, forced: force };
  } finally {
    await rm(clean, { recursive: true, force: true });
    await project.run(['update-ref', '-d', PUSH_REF]).catch(() => undefined);
  }
}

/**
 * Puts the current branch on top of `onto` (a commit already in the folder). 'done' when it
 * finished; 'conflicts' when it stopped half way, with the rebase left in progress for the AI.
 */
export async function rebaseOnto(
  dir: string,
  onto: string,
  author: { name: string; email: string },
): Promise<'done' | 'conflicts'> {
  const project = await openProjectGit(dir);
  await mustBeQuiet(dir, project);
  if ((await currentBranch(project)) === null) {
    throw new GitOpError('detached_head', 'HEAD is not on a branch');
  }
  try {
    await project.run([
      '-c',
      `user.name=${author.name}`,
      '-c',
      `user.email=${author.email}`,
      '-c',
      'core.editor=true',
      'rebase',
      '-q',
      onto,
    ]);
    return 'done';
  } catch (error) {
    if ((await inProgress(dir)) === 'rebasing') return 'conflicts';
    throw new GitOpError('rebase_failed', error instanceof GitError ? error.stderr : 'failed');
  }
}

export async function stashChanges(
  dir: string,
  action: 'push' | 'pop',
  author: { name: string; email: string },
): Promise<void> {
  const project = await openProjectGit(dir);
  if ((await inProgress(dir)) !== 'clean') {
    throw new GitOpError('operation_in_progress', 'a rebase or merge is half done');
  }
  const identity = ['-c', `user.name=${author.name}`, '-c', `user.email=${author.email}`];
  if (action === 'push') {
    if (!(await pending(project))) throw new GitOpError('nothing_to_stash', 'nothing to save');
    await project.run([
      ...identity,
      'stash',
      'push',
      '--include-untracked',
      '-m',
      'DevPod: cambios guardados aparte',
    ]);
    return;
  }
  if ((await project.run(['stash', 'list'])) === '') {
    throw new GitOpError('no_stash', 'there is nothing saved aside');
  }
  if (await pending(project)) throw new GitOpError('dirty_tree', 'there are pending changes');
  try {
    await project.run([...identity, 'stash', 'pop', '--quiet']);
  } catch {
    // It clashes with the branch: back to a clean folder; the changes stay saved.
    await project.run(['reset', '-q', '--merge']).catch(() => undefined);
    throw new GitOpError('stash_conflict', 'the saved changes clash with this branch');
  }
}

/** `reset --soft HEAD~1`, only for a commit that nobody has: the changes stay, as pending. */
export async function undoLastCommit(dir: string, base: string | null): Promise<void> {
  const project = await openProjectGit(dir);
  if ((await inProgress(dir)) !== 'clean') {
    throw new GitOpError('operation_in_progress', 'a rebase or merge is half done');
  }
  if ((await sha(project, 'HEAD~1')) === null) {
    throw new GitOpError('nothing_to_undo', 'HEAD has no parent');
  }
  const branch = await currentBranch(project);
  const published = base !== null && (await count(project, `${base}..HEAD`)) === 0;
  const onGitHub =
    branch !== null &&
    (await sha(project, `${REMOTE}${branch}`)) !== null &&
    (await count(project, `${REMOTE}${branch}..HEAD`)) === 0;
  if (published || onGitHub) throw new GitOpError('already_pushed', 'the commit was pushed');
  await project.run(['reset', '-q', '--soft', 'HEAD~1']);
}
