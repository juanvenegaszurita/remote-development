import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GitError, runGit } from './exec.js';
import { openProjectGit, type ProjectGit } from './project.js';

export type PublishErrorCode =
  | 'nothing_to_publish'
  | 'invalid_branch'
  | 'invalid_message'
  | 'preview_diverged'
  | 'push_rejected'
  | 'push_failed';

export class PublishError extends Error {
  override name = 'PublishError';
  constructor(
    readonly code: PublishErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface PublishInput {
  /** Project folder. */
  dir: string;
  /** Last published commit (full sha): there must be something after it. */
  base: string;
  message: string;
  author: { name: string; email: string };
  /** Credential-free remote URL from the database (never the folder's own config). */
  remoteUrl: string;
  branch: string;
  /**
   * Branch of the Spec-Driven feature in progress: pushed too, in the same atomic push
   * (both move or neither does). Fast-forward only as well.
   */
  featureBranch?: string | undefined;
  token: string;
}

export interface PublishResult {
  commit: string;
  /** A commit was made from uncommitted changes (else only Claude's commits were pushed). */
  committed: boolean;
}

const PUBLISH_REF = 'refs/devpod/publish';

export async function validateBranch(branch: string): Promise<void> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(branch)) {
    throw new PublishError('invalid_branch', 'invalid branch name');
  }
  try {
    await runGit(['check-ref-format', '--branch', branch], { cwd: tmpdir() });
  } catch {
    throw new PublishError('invalid_branch', 'invalid branch name');
  }
}

export function validateMessage(message: string): string {
  const clean = message.replace(/\r\n/g, '\n').trim();
  if (clean === '' || clean.length > 5000 || clean.includes('\0')) {
    throw new PublishError('invalid_message', 'invalid commit message');
  }
  return clean;
}

/**
 * Commits everything pending in the project folder (hooks off, fixed author).
 * Returns false when there was nothing to commit. Only inside the project's queue slot.
 */
export async function commitPending(
  project: ProjectGit,
  author: { name: string; email: string },
  message: string,
): Promise<boolean> {
  const clean = validateMessage(message);
  const pending = await project.run(['status', '--porcelain', '-z', '--untracked-files=all']);
  if (pending === '') return false;
  await project.run(['add', '-A']);
  await project.run([
    '-c',
    `user.name=${author.name}`,
    '-c',
    `user.email=${author.email}`,
    'commit',
    '-q',
    '--no-verify',
    '-m',
    clean,
  ]);
  return true;
}

/**
 * Commits what is pending in the folder and pushes it to the preview branch.
 *
 * The push never runs in the project folder: its .git/config (url.*.insteadOf, http.proxy,
 * pushurl...) and hooks are Claude's to edit. A fresh bare repo fetches the commit from
 * the folder without any token and pushes it to the URL stored by the server, with the
 * token only in that push's environment (GIT_ASKPASS). Fast-forward only: never forced.
 */
export async function publishProject(input: PublishInput): Promise<PublishResult> {
  const message = validateMessage(input.message);
  await validateBranch(input.branch);
  const featureBranch =
    input.featureBranch !== undefined && input.featureBranch !== input.branch
      ? input.featureBranch
      : undefined;
  if (featureBranch !== undefined) await validateBranch(featureBranch);
  if (input.remoteUrl.startsWith('-')) throw new PublishError('push_failed', 'invalid remote');

  const project = await openProjectGit(input.dir);
  const committed = await commitPending(project, input.author, message);
  const head = (await project.run(['rev-parse', '--verify', 'HEAD^{commit}'])).trim();
  if (head === input.base) throw new PublishError('nothing_to_publish', 'nothing to publish');
  await project.run(['update-ref', PUBLISH_REF, head]);

  const clean = await mkdtemp(join(tmpdir(), 'devpod-publish-'));
  try {
    const env = { GIT_DIR: clean };
    await runGit(['init', '--bare', '-q', clean], { cwd: clean });
    // Local fetch, no token: only objects travel, none of the folder's config.
    await runGit(
      [
        '-c',
        'protocol.file.allow=always',
        'fetch',
        '-q',
        '--no-tags',
        input.dir,
        `${PUBLISH_REF}:refs/heads/publish`,
      ],
      { cwd: clean, env },
    );
    const fetched = (await runGit(['rev-parse', 'refs/heads/publish'], { cwd: clean, env })).trim();
    if (fetched !== head) throw new PublishError('push_failed', 'fetched commit differs');
    try {
      const refspecs = [`refs/heads/publish:refs/heads/${input.branch}`];
      if (featureBranch !== undefined)
        refspecs.push(`refs/heads/publish:refs/heads/${featureBranch}`);
      const atomic = refspecs.length > 1 ? ['--atomic'] : [];
      await runGit(['push', ...atomic, input.remoteUrl, ...refspecs], {
        cwd: clean,
        env,
        token: input.token,
        timeoutMs: 5 * 60_000,
      });
    } catch (error) {
      const detail = error instanceof GitError ? error.stderr : '';
      if (/non-fast-forward|fetch first|\[rejected\]/i.test(detail)) {
        throw new PublishError('preview_diverged', 'the remote branch has other commits');
      }
      if (/\[remote rejected\]|protected branch|denied/i.test(detail)) {
        throw new PublishError('push_rejected', detail.slice(0, 500));
      }
      // GitError messages are already redacted of the token.
      throw new PublishError('push_failed', detail.slice(0, 500));
    }
  } finally {
    await rm(clean, { recursive: true, force: true });
    await project.run(['update-ref', '-d', PUBLISH_REF]).catch(() => undefined);
  }
  return { commit: head, committed };
}
