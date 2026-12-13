import { githubRepoUrlSchema } from '@devpod/shared';

export interface GitHubRepo {
  owner: string;
  name: string;
  /** Canonical clone URL, never with credentials: https://github.com/<owner>/<name>.git */
  cloneUrl: string;
}

export type GitHubErrorCode =
  'invalid_url' | 'invalid_token' | 'repo_not_found' | 'no_push_permission' | 'github_unavailable';

export class GitHubError extends Error {
  override name = 'GitHubError';
  constructor(
    readonly code: GitHubErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export function parseGitHubRepoUrl(url: string): GitHubRepo {
  const parsed = githubRepoUrlSchema.safeParse(url);
  if (!parsed.success) throw new GitHubError('invalid_url', 'not a GitHub HTTPS repository URL');
  const [, owner = '', rawName = ''] = new URL(parsed.data).pathname.split('/');
  const name = rawName.replace(/\.git$/, '');
  if (name === '' || name === '.' || name === '..') {
    throw new GitHubError('invalid_url', 'not a GitHub HTTPS repository URL');
  }
  return { owner, name, cloneUrl: `https://github.com/${owner}/${name}.git` };
}

export interface RepoAccess {
  defaultBranch: string;
  private: boolean;
}

export interface GitHubClient {
  /** Fails unless the token can read the repository and push to it. */
  verifyPushAccess(repo: GitHubRepo, token: string): Promise<RepoAccess>;
}

interface RepoResponse {
  default_branch?: unknown;
  private?: unknown;
  permissions?: { push?: unknown };
}

export function createGitHubClient(fetchImpl: typeof fetch = fetch): GitHubClient {
  async function call(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetchImpl(url, { ...init, signal: AbortSignal.timeout(15_000) });
    } catch {
      throw new GitHubError('github_unavailable', 'GitHub did not answer');
    }
  }

  return {
    async verifyPushAccess(repo, token) {
      // 1) The token is valid and its user can see and write the repository.
      const api = await call(`https://api.github.com/repos/${repo.owner}/${repo.name}`, {
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'devpod',
        },
      });
      if (api.status === 401) throw new GitHubError('invalid_token', 'token rejected by GitHub');
      if (api.status === 403 || api.status === 404) {
        throw new GitHubError('repo_not_found', 'repository not found or not visible to the token');
      }
      if (!api.ok) throw new GitHubError('github_unavailable', `GitHub API answered ${api.status}`);
      const body = (await api.json()) as RepoResponse;
      if (body.permissions?.push !== true) {
        throw new GitHubError(
          'no_push_permission',
          'the token user cannot push to this repository',
        );
      }

      // 2) The token itself can push. For fine-grained tokens `permissions` above reflects the
      //    user, not the token; GitHub only advertises receive-pack to credentials with write
      //    access (Contents: read and write).
      const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
      const probe = await call(
        `https://github.com/${repo.owner}/${repo.name}.git/info/refs?service=git-receive-pack`,
        { headers: { Authorization: `Basic ${basic}`, 'User-Agent': 'git/2.47 devpod' } },
      );
      await probe.body?.cancel();
      if (probe.status === 401 || probe.status === 403 || probe.status === 404) {
        throw new GitHubError(
          'no_push_permission',
          'the token cannot push (needs Contents: write)',
        );
      }
      if (!probe.ok) throw new GitHubError('github_unavailable', `GitHub answered ${probe.status}`);

      return {
        defaultBranch: typeof body.default_branch === 'string' ? body.default_branch : 'main',
        private: body.private === true,
      };
    },
  };
}
