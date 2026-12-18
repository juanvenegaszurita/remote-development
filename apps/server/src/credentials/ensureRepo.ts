import type { CreateIfMissing } from '@devpod/shared';
import {
  GitHubError,
  type GitHubAccountClient,
  type GitHubClient,
  type GitHubRepo,
  type RepoAccess,
} from './github.js';

/** What it takes to create the repo of a link that points at nothing (F21). */
export type RepoCreator = Pick<GitHubAccountClient, 'account' | 'createRepo'>;

export interface EnsureRepoOptions {
  /** Waits between the checks that follow a creation; tests pass a no-op. */
  sleep?: (ms: number) => Promise<void>;
}

/** GitHub can take a moment to show a repo it just created. */
const RETRIES = 5;
const RETRY_MS = 800;

/**
 * Checks that the token can push to the repo. If GitHub does not find it and the person asked
 * for it (`create`), the repo is created first, in the token's account or in the organization
 * the link names, with a README so that it has a first commit, and checked again.
 *
 * Never creates anything unless `create` is given: a typo in a link must not make a repo. Any
 * other failure (a bad token, no push permission) is passed on as it came.
 */
export async function verifyOrCreateRepo(
  github: GitHubClient & Partial<RepoCreator>,
  repo: GitHubRepo,
  token: string,
  create: CreateIfMissing | undefined,
  options: EnsureRepoOptions = {},
): Promise<RepoAccess> {
  try {
    return await github.verifyPushAccess(repo, token);
  } catch (error) {
    if (!create || !(error instanceof GitHubError) || error.code !== 'repo_not_found') throw error;
  }
  if (!github.account || !github.createRepo) {
    throw new GitHubError('github_unavailable', 'this server cannot create repositories');
  }
  const { login } = await github.account(token);
  await github.createRepo(token, {
    org: repo.owner.toLowerCase() === login.toLowerCase() ? null : repo.owner,
    name: repo.name,
    description: create.description || undefined,
    private: create.private ?? true,
  });

  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await github.verifyPushAccess(repo, token);
    } catch (error) {
      const notYet = error instanceof GitHubError && error.code === 'repo_not_found';
      if (!notYet || attempt >= RETRIES) throw error;
      await sleep(RETRY_MS);
    }
  }
}
