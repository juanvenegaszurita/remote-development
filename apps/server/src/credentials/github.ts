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
  | 'saved_token_not_found'
  /** Creating a repo (F17): GitHub refused the token, the account or the name. */
  | 'no_create_permission'
  | 'owner_not_found'
  | 'repo_name_rejected'
  /** Deploy keys (F20): the token cannot administer the repo. */
  | 'no_admin_permission';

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
  listRepos(token: string): Promise<Omit<GithubRepoList, 'login'>>;
  /** Creates a repo with a README (F17); `org` null: in the token user's account. */
  createRepo(token: string, repo: NewRepo): Promise<GithubRepoOption>;
}

/** Deploy keys: a read-only SSH key that lets Coolify clone a private repo (F20). */
export interface GitHubDeployKeyClient {
  /** Adds `publicKey` as a read-only deploy key of the repo; needs Administration: write. */
  addDeployKey(
    token: string,
    repo: GitHubRepo,
    key: { title: string; publicKey: string },
  ): Promise<{ id: number }>;
  /** Removes a key this server added (to undo a creation that did not finish). */
  removeDeployKey(token: string, repo: GitHubRepo, id: number): Promise<void>;
}

export interface NewRepo {
  org: string | null;
  name: string;
  description: string | undefined;
  private: boolean;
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
): GitHubClient & GitHubAccountClient & GitHubDeployKeyClient {
  async function call(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetchImpl(url, { ...init, signal: AbortSignal.timeout(15_000) });
    } catch {
      throw new GitHubError('github_unavailable', 'GitHub did not answer');
    }
  }

  const rest = (path: string, token: string, body?: object, method?: string) =>
    call(`https://api.github.com${path}`, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'devpod',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { method: method ?? 'POST', body: JSON.stringify(body) } : {}),
      ...(!body && method ? { method } : {}),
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

    async createRepo(token, repo) {
      const response = await rest(
        repo.org === null ? '/user/repos' : `/orgs/${repo.org}/repos`,
        token,
        {
          name: repo.name,
          ...(repo.description ? { description: repo.description } : {}),
          private: repo.private,
          // A first commit in the default branch: the preview branch starts from it.
          auto_init: true,
        },
      );
      if (response.status === 401)
        throw new GitHubError('invalid_token', 'token rejected by GitHub');
      if (response.status === 403) {
        throw new GitHubError('no_create_permission', 'the token cannot create repositories');
      }
      if (response.status === 404) throw new GitHubError('owner_not_found', 'no such organization');
      if (response.status === 422) {
        throw new GitHubError('repo_name_rejected', 'GitHub refused the repository name');
      }
      if (!response.ok) {
        throw new GitHubError('github_unavailable', `GitHub API answered ${response.status}`);
      }
      const body = (await response.json()) as ListedRepo;
      if (typeof body.full_name !== 'string') {
        throw new GitHubError('github_unavailable', 'GitHub did not name the new repository');
      }
      return {
        fullName: body.full_name,
        url: `https://github.com/${body.full_name}`,
        private: body.private === true,
        description: typeof body.description === 'string' ? body.description : null,
      };
    },

    async addDeployKey(token, repo, key) {
      const response = await rest(`/repos/${repo.owner}/${repo.name}/keys`, token, {
        title: key.title,
        key: key.publicKey,
        read_only: true,
      });
      if (response.status === 401)
        throw new GitHubError('invalid_token', 'token rejected by GitHub');
      if (response.status === 403 || response.status === 404) {
        throw new GitHubError('no_admin_permission', 'the token cannot add deploy keys');
      }
      if (!response.ok) {
        throw new GitHubError('github_unavailable', `GitHub API answered ${response.status}`);
      }
      const body = (await response.json()) as { id?: unknown };
      if (typeof body.id !== 'number') {
        throw new GitHubError('github_unavailable', 'GitHub did not say which key it added');
      }
      return { id: body.id };
    },

    async removeDeployKey(token, repo, id) {
      const response = await rest(
        `/repos/${repo.owner}/${repo.name}/keys/${id}`,
        token,
        undefined,
        'DELETE',
      );
      await response.body?.cancel();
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
