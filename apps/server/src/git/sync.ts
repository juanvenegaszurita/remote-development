import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GitError, runGit } from './exec.js';
import { openProjectGit, type ProjectGit } from './project.js';
import { validateBranch } from './publish.js';

export type SyncErrorCode = 'fetch_failed' | 'fetch_rejected';

export class SyncError extends Error {
  override name = 'SyncError';
  constructor(
    readonly code: SyncErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface FetchUpstreamInput {
  /** Repo folder (the project folder for the principal). */
  dir: string;
  /** Credential-free remote URL from the database (never the folder's own config). */
  remoteUrl: string;
  branch: string;
  token: string;
}

/**
 * Where the repo stands against its preview branch on GitHub.
 * - no_remote_branch: GitHub has no such branch yet (the first Publish creates it).
 * - up_to_date: everything on GitHub is already here.
 * - fast_forwarded: nothing local was missing on GitHub; the folder moved to GitHub's commit.
 * - needs_merge: both sides have commits; `origin/<branch>` holds GitHub's for the merge.
 */
export type SyncStatus = 'no_remote_branch' | 'up_to_date' | 'fast_forwarded' | 'needs_merge';

export interface FetchUpstreamResult {
  status: SyncStatus;
  /** GitHub's commit (full sha); null with no_remote_branch. */
  upstream: string | null;
  /** Commits on GitHub missing here (before a fast-forward). */
  behind: number;
  /** Ref in the folder that holds GitHub's commit, for Claude's merge. */
  ref: string;
}

/** Ref the server owns while importing GitHub's commit into the folder. */
const IMPORT_REF = 'refs/devpod/upstream';

/**
 * Brings the preview branch from GitHub into the repo folder, without merging it.
 *
 * Like Publish, the network part never runs in the folder (its .git/config is Claude's to
 * edit): a fresh bare repo fetches from the URL stored by the server, with the token only
 * in that git's environment. The folder then takes the objects from that bare repo, with
 * no token, and `refs/remotes/origin/<branch>` is set to the commit the server fetched
 * (checked, so the folder's config cannot swap it).
 *
 * A fast-forward is done here only when the work tree has nothing pending; any real merge
 * is left to Claude (needs_merge). Only inside the project's queue slot.
 */
export async function fetchUpstream(input: FetchUpstreamInput): Promise<FetchUpstreamResult> {
  // Throws PublishError('invalid_branch'), as Publish does.
  await validateBranch(input.branch);
  if (input.remoteUrl.startsWith('-')) throw new SyncError('fetch_failed', 'invalid remote');
  const ref = `refs/remotes/origin/${input.branch}`;

  const clean = await mkdtemp(join(tmpdir(), 'devpod-sync-'));
  let upstream: string;
  try {
    const env = { GIT_DIR: clean };
    await runGit(['init', '--bare', '-q', clean], { cwd: clean, env });
    const remote = await runGit(['ls-remote', '--heads', input.remoteUrl, input.branch], {
      cwd: clean,
      env,
      token: input.token,
      timeoutMs: 2 * 60_000,
    }).catch((error: unknown) => {
      throw fetchError(error);
    });
    if (!remote.split('\n').some((line) => line.endsWith(`\trefs/heads/${input.branch}`))) {
      return { status: 'no_remote_branch', upstream: null, behind: 0, ref };
    }
    await runGit(
      [
        'fetch',
        '-q',
        '--no-tags',
        input.remoteUrl,
        `+refs/heads/${input.branch}:refs/heads/upstream`,
      ],
      { cwd: clean, env, token: input.token, timeoutMs: 5 * 60_000 },
    ).catch((error: unknown) => {
      throw fetchError(error);
    });
    upstream = (
      await runGit(['rev-parse', 'refs/heads/upstream^{commit}'], { cwd: clean, env })
    ).trim();

    // Local fetch, no token: only objects travel into the folder.
    const project = await openProjectGit(input.dir);
    await project.run([
      '-c',
      'protocol.file.allow=always',
      'fetch',
      '-q',
      '--no-tags',
      '--no-write-fetch-head',
      clean,
      `+refs/heads/upstream:${IMPORT_REF}`,
    ]);
    const imported = (await project.run(['rev-parse', `${IMPORT_REF}^{commit}`])).trim();
    if (imported !== upstream) throw new SyncError('fetch_failed', 'imported commit differs');
    await project.run(['update-ref', ref, upstream]);
    await project.run(['update-ref', '-d', IMPORT_REF]);

    const head = (await project.run(['rev-parse', '--verify', 'HEAD^{commit}'])).trim();
    const behind = Number(
      (await project.run(['rev-list', '--count', `${head}..${upstream}`])).trim(),
    );
    if (await isAncestor(project, upstream, head)) {
      return { status: 'up_to_date', upstream, behind: 0, ref };
    }
    if (await isAncestor(project, head, upstream)) {
      const pending = await project.run(['status', '--porcelain', '-z', '--untracked-files=all']);
      if (pending === '') {
        await project.run(['merge', '-q', '--ff-only', upstream]);
        return { status: 'fast_forwarded', upstream, behind, ref };
      }
    }
    return { status: 'needs_merge', upstream, behind, ref };
  } finally {
    await rm(clean, { recursive: true, force: true });
  }
}

/** Whether `commit` is in the history of HEAD (after Claude's merge). Inside the slot. */
export async function containsCommit(dir: string, commit: string): Promise<boolean> {
  const project = await openProjectGit(dir);
  const head = (await project.run(['rev-parse', '--verify', 'HEAD^{commit}'])).trim();
  return isAncestor(project, commit, head);
}

/** No commit of `ancestor` is missing from `descendant`. */
async function isAncestor(
  project: ProjectGit,
  ancestor: string,
  descendant: string,
): Promise<boolean> {
  const missing = await project.run(['rev-list', '--count', `${descendant}..${ancestor}`]);
  return missing.trim() === '0';
}

function fetchError(error: unknown): SyncError {
  const detail = error instanceof GitError ? error.stderr : '';
  if (/not found|denied|403|401|authentication/i.test(detail)) {
    return new SyncError('fetch_rejected', detail.slice(0, 500));
  }
  return new SyncError('fetch_failed', detail.slice(0, 500));
}
