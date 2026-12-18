import { randomUUID } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import {
  addGithubTokenInputSchema,
  createGithubRepoInputSchema,
  MAX_GITHUB_TOKENS,
  replaceGithubTokenInputSchema,
  type AddGithubTokenInput,
  type GithubRepoList,
  type GithubRepoOption,
  type GithubTokenDto,
  type ReplacedGithubToken,
} from '@devpod/shared';
import { repoTokenAad } from '../projects/repos.js';
import {
  GitHubError,
  parseGitHubRepoUrl,
  type GitHubAccountClient,
  type GitHubClient,
} from './github.js';
import type { EncryptedSecret, Vault } from './vault.js';

export type GithubTokenErrorCode = 'token_name_taken' | 'too_many_tokens';

export class GithubTokenError extends Error {
  override name = 'GithubTokenError';
  constructor(
    readonly code: GithubTokenErrorCode,
    message: string,
  ) {
    super(message);
  }
}

interface TokenRow {
  id: string;
  user_id: string;
  name: string;
  login: string;
  expires_at: string | null;
  ciphertext: Buffer;
  iv: Buffer;
  auth_tag: Buffer;
  key_version: number;
  created_at: string;
}

/** A repo whose token came from a saved one. `repoId` null: the principal. */
interface Link {
  projectId: string;
  project: string;
  repoId: string | null;
  repoUrl: string;
}

/** Encryption context: a ciphertext copied to another row fails to decrypt. */
const contextOf = (id: string) => `github_token:${id}`;

export interface GithubTokensDeps {
  db: Database;
  vault: Vault;
  github: GitHubClient & GitHubAccountClient;
}

/**
 * Each person's saved GitHub tokens (F16). Adding a repo with one copies it to that repo,
 * encrypted as always, and keeps the link: git keeps reading one token per repo, and a renewed
 * token reaches every repo that uses it.
 */
export function createGithubTokens({ db, vault, github }: GithubTokensDeps) {
  const q = {
    list: db.prepare<[string], TokenRow>(
      'SELECT * FROM github_tokens WHERE user_id = ? ORDER BY created_at, rowid',
    ),
    get: db.prepare<[string, string], TokenRow>(
      'SELECT * FROM github_tokens WHERE id = ? AND user_id = ?',
    ),
    insert: db.prepare(
      `INSERT INTO github_tokens (id, user_id, name, login, expires_at, ciphertext, iv, auth_tag,
         key_version) VALUES (@id, @userId, @name, @login, @expiresAt, @ciphertext, @iv, @authTag,
         @keyVersion)`,
    ),
    replace: db.prepare(
      `UPDATE github_tokens SET login = @login, expires_at = @expiresAt, ciphertext = @ciphertext,
         iv = @iv, auth_tag = @authTag, key_version = @keyVersion WHERE id = @id`,
    ),
    remove: db.prepare<[string, string]>('DELETE FROM github_tokens WHERE id = ? AND user_id = ?'),
    links: db.prepare<{ id: string }, Link>(
      `SELECT p.id AS projectId, p.name AS project, NULL AS repoId, p.repo_url AS repoUrl
         FROM credentials c JOIN projects p ON p.id = c.project_id WHERE c.github_token_id = @id
       UNION ALL
       SELECT p.id, p.name, r.id, r.repo_url
         FROM project_repos r JOIN projects p ON p.id = r.project_id
         WHERE r.github_token_id = @id AND r.status != 'removed'
       ORDER BY project`,
    ),
    setPrincipal: db.prepare(
      `UPDATE credentials SET ciphertext = @ciphertext, iv = @iv, auth_tag = @authTag,
         key_version = @keyVersion, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE project_id = @projectId AND github_token_id = @id`,
    ),
    setExtra: db.prepare(
      `UPDATE project_repos SET token_ciphertext = @ciphertext, token_iv = @iv,
         token_auth_tag = @authTag, token_key_version = @keyVersion,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = @repoId AND github_token_id = @id AND status != 'removed'`,
    ),
  };

  const must = (userId: string, id: string): TokenRow => {
    const row = q.get.get(id, userId);
    if (!row) throw new GitHubError('saved_token_not_found', 'saved token not found');
    return row;
  };

  const toDto = (row: TokenRow): GithubTokenDto => ({
    id: row.id,
    name: row.name,
    login: row.login,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    projects: [...new Set(q.links.all({ id: row.id }).map((link) => link.project))],
  });

  const columns = (secret: EncryptedSecret) => ({
    ciphertext: secret.ciphertext,
    iv: secret.iv,
    authTag: secret.authTag,
    keyVersion: secret.keyVersion,
  });

  /** The value of a person's saved token: only for GitHub calls and to copy it to a repo. */
  function secret(userId: string, id: string): string {
    const row = must(userId, id);
    return vault.decrypt(
      {
        ciphertext: row.ciphertext,
        iv: row.iv,
        authTag: row.auth_tag,
        keyVersion: row.key_version,
      },
      contextOf(id),
    );
  }

  /** The name given, or the login (numbered if it is taken). */
  function freeName(userId: string, wanted: string | undefined, login: string): string {
    const taken = new Set(q.list.all(userId).map((row) => row.name.toLowerCase()));
    if (wanted) {
      if (taken.has(wanted.toLowerCase())) {
        throw new GithubTokenError('token_name_taken', 'another token has that name');
      }
      return wanted;
    }
    let name = login;
    for (let n = 2; taken.has(name.toLowerCase()); n += 1) name = `${login} ${n}`;
    return name;
  }

  return {
    list: (userId: string): GithubTokenDto[] => q.list.all(userId).map(toDto),
    secret,

    /** Saves a token after asking GitHub whose it is. */
    async add(userId: string, rawInput: AddGithubTokenInput): Promise<GithubTokenDto> {
      const input = addGithubTokenInputSchema.parse(rawInput);
      const account = await github.account(input.token);
      const id = randomUUID();
      db.transaction(() => {
        if (q.list.all(userId).length >= MAX_GITHUB_TOKENS) {
          throw new GithubTokenError('too_many_tokens', 'too many tokens');
        }
        q.insert.run({
          id,
          userId,
          name: freeName(userId, input.name, account.login),
          ...account,
          ...columns(vault.encrypt(input.token, contextOf(id))),
        });
      })();
      return toDto(must(userId, id));
    },

    /**
     * A renewed token. Every repo that used the old value gets the new one, if it can push
     * there; the others keep theirs and are reported.
     */
    async replace(userId: string, id: string, rawInput: unknown): Promise<ReplacedGithubToken> {
      const { token } = replaceGithubTokenInputSchema.parse(rawInput);
      must(userId, id);
      const account = await github.account(token);
      const checked = await Promise.all(
        q.links.all({ id }).map(async (link) => {
          try {
            await github.verifyPushAccess(parseGitHubRepoUrl(link.repoUrl), token);
            return { link, ok: true };
          } catch (error) {
            // GitHub did not answer: nothing changes, so it can be tried again.
            if (error instanceof GitHubError && error.code !== 'github_unavailable') {
              return { link, ok: false };
            }
            throw error;
          }
        }),
      );
      db.transaction(() => {
        must(userId, id);
        q.replace.run({ id, ...account, ...columns(vault.encrypt(token, contextOf(id))) });
        for (const { link, ok } of checked) {
          if (!ok) continue;
          const { projectId, repoId } = link;
          if (repoId === null) {
            q.setPrincipal.run({ id, projectId, ...columns(vault.encrypt(token, projectId)) });
          } else {
            const secretOfRepo = vault.encrypt(token, repoTokenAad(projectId, repoId));
            q.setExtra.run({ id, repoId, ...columns(secretOfRepo) });
          }
        }
      })();
      return {
        token: toDto(must(userId, id)),
        failed: checked
          .filter(({ ok }) => !ok)
          .map(({ link }) => ({ project: link.project, repoUrl: link.repoUrl })),
      };
    },

    /** Forgets it. The repos added with it keep their own copy (the link becomes NULL). */
    remove(userId: string, id: string): void {
      must(userId, id);
      q.remove.run(id, userId);
    },

    async repos(userId: string, id: string): Promise<GithubRepoList> {
      const value = secret(userId, id);
      return { login: must(userId, id).login, ...(await github.listRepos(value)) };
    },

    /** A new repo in the token user's account or in an organization (F17). */
    async createRepo(userId: string, id: string, rawInput: unknown): Promise<GithubRepoOption> {
      const input = createGithubRepoInputSchema.parse(rawInput);
      const value = secret(userId, id);
      const { login } = must(userId, id);
      const org =
        input.owner === undefined || input.owner.toLowerCase() === login.toLowerCase()
          ? null
          : input.owner;
      return github.createRepo(value, {
        org,
        name: input.name,
        description: input.description || undefined,
        private: input.private,
      });
    },
  };
}

export type GithubTokens = ReturnType<typeof createGithubTokens>;

/** The token of a repo being added: a saved one of that person, or the one they pasted. */
export function resolveToken(
  tokens: Pick<GithubTokens, 'secret'> | undefined,
  userId: string | undefined,
  input: { token?: string | undefined; tokenId?: string | undefined },
): { token: string; tokenId: string | null } | undefined {
  if (input.tokenId !== undefined) {
    if (!tokens || userId === undefined) {
      throw new GitHubError('saved_token_not_found', 'saved tokens need a person');
    }
    return { token: tokens.secret(userId, input.tokenId), tokenId: input.tokenId };
  }
  return input.token === undefined ? undefined : { token: input.token, tokenId: null };
}
