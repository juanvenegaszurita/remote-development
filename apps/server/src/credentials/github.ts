import { githubRepoUrlSchema, type GithubRepoList, type GithubRepoOption } from '@devpod/shared';

export interface GitHubRepo {
  owner: string;
  name: string;
  /** Canonical clone URL, never with credentials: https://github.com/<owner>/<name>.git */
  cloneUrl: string;
}

export type GitHubErrorCode =
  | 'invalid_url'
  | 'invalid_token'
  | 'repo_not_found'
  | 'no_push_permission'
  | 'github_unavailable'
  /** The person has no such saved token (F16). */
  | 'saved_token_not_found';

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

export interface GitHubAccount {
  login: string;
  /** ISO date, or null when GitHub does not report one. */
  expiresAt: string | null;
}

/** What a token says about itself, for the saved tokens (F16). */
export interface GitHubAccountClient {
  account(token: string): Promise<GitHubAccount>;
  /** Repos the token's user can write to, latest pushed first; archived ones are left out. */
  listRepos(token: string): Promise<GithubRepoList>;
}

/** 100 repos per page: up to 1000 repos. */
const MAX_REPO_PAGES = 10;

/** Header with the expiry of a token, like `2026-03-01 10:00:00 UTC`. */
function expiryOf(response: Response): string | null {
  const time = Date.parse(response.headers.get('github-authentication-token-expiration') ?? '');
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

interface ListedRepo {
  full_name?: unknown;
  private?: unknown;
  archived?: unknown;
  description?: unknown;
  permissions?: { push?: unknown };
}

interface RepoResponse {
  default_branch?: unknown;
  private?: unknown;
  permissions?: { push?: unknown };
}

export function createGitHubClient(
  fetchImpl: typeof fetch = fetch,
): GitHubClient & GitHubAccountClient {
  async function call(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetchImpl(url, { ...init, signal: AbortSignal.timeout(15_000) });
    } catch {
      throw new GitHubError('github_unavailable', 'GitHub did not answer');
    }
  }

  const rest = (path: string, token: string) =>
    call(`https://api.github.com${path}`, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'devpod',
      },
    });

  /** The answer of a call about the token itself, not about a repo. */
  async function own(path: string, token: string): Promise<Response> {
    const response = await rest(path, token);
    if (response.status === 401) throw new GitHubError('invalid_token', 'token rejected by GitHub');
    if (!response.ok) {
      throw new GitHubError('github_unavailable', `GitHub API answered ${response.status}`);
    }
    return response;
  }

  return {
    async account(token) {
      const response = await own('/user', token);
      const body = (await response.json()) as { login?: unknown };
      if (typeof body.login !== 'string') {
        throw new GitHubError('github_unavailable', 'GitHub did not say whose token it is');
      }
      return { login: body.login, expiresAt: expiryOf(response) };
    },

    async listRepos(token) {
      const repos: GithubRepoOption[] = [];
      for (let page = 1; page <= MAX_REPO_PAGES; page += 1) {
        const response = await own(`/user/repos?per_page=100&sort=pushed&page=${page}`, token);
        const body = (await response.json()) as ListedRepo[];
        for (const repo of body) {
          if (typeof repo.full_name !== 'string') continue;
          if (repo.archived === true || repo.permissions?.push !== true) continue;
          repos.push({
            fullName: repo.full_name,
            url: `https://github.com/${repo.full_name}`,
            private: repo.private === true,
            description: typeof repo.description === 'string' ? repo.description : null,
          });
        }
        if (body.length < 100) return { repos, truncated: false };
      }
      return { repos, truncated: true };
    },

    async verifyPushAccess(repo, token) {
      // 1) The token is valid and its user can see and write the repository.
      const api = await rest(`/repos/${repo.owner}/${repo.name}`, token);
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
