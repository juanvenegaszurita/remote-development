import type { Database } from 'better-sqlite3';
import {
  MAIN_REPO_ID,
  type DeployTrigger,
  type ProjectRepoDto,
  type RepoRole,
  type RepoStatus,
} from '@devpod/shared';
import type { Vault } from '../credentials/vault.js';

/**
 * The repos of a project (F5): the first one lives in `projects` and the others in
 * `project_repos`. Every repo has a folder inside the project folder (F18); only a project
 * with a single repo keeps it at the project folder itself (path '').
 */
export interface WorkspaceRepo {
  /** MAIN_REPO_ID for the principal. */
  id: string;
  principal: boolean;
  /** Folder relative to the project folder: '' only for the repo of a one-repo project. */
  path: string;
  repoUrl: string;
  role: RepoRole;
  previewBranch: string;
  coolifyAppUuid: string | null;
  /** Last published commit: the diff, Discard and Publish start here. */
  baseCommit: string | null;
  status: RepoStatus;
  statusDetail: string | null;
}

interface PrincipalRow {
  id: string;
  principal_folder: string | null;
  repo_url: string;
  repo_role: RepoRole;
  preview_branch: string;
  coolify_app_uuid: string | null;
  base_commit: string | null;
  status: string;
  status_detail: string | null;
}

interface RepoRow {
  id: string;
  project_id: string;
  slug: string;
  role: RepoRole;
  repo_url: string;
  preview_branch: string;
  coolify_app_uuid: string | null;
  base_commit: string | null;
  status: RepoStatus | 'removed';
  status_detail: string | null;
}

interface TokenRow {
  token_ciphertext: Buffer | null;
  token_iv: Buffer | null;
  token_auth_tag: Buffer | null;
  token_key_version: number | null;
}

export interface NewRepo {
  id: string;
  projectId: string;
  slug: string;
  role: RepoRole;
  repoUrl: string;
  previewBranch: string;
  coolifyAppUuid: string | null;
  token: string;
  /** The saved token it was copied from (F16). */
  githubTokenId?: string | null;
}

/** Authenticated data of a secondary repo's token: copied to another repo, it does not decrypt. */
export const repoTokenAad = (projectId: string, repoId: string): string => `${projectId}:${repoId}`;

const REPO_COLUMNS = `id, project_id, slug, role, repo_url, preview_branch, coolify_app_uuid,
                      base_commit, status, status_detail`;

function principalOf(row: PrincipalRow): WorkspaceRepo {
  return {
    id: MAIN_REPO_ID,
    principal: true,
    path: row.principal_folder ?? '',
    repoUrl: row.repo_url,
    role: row.repo_role,
    previewBranch: row.preview_branch,
    coolifyAppUuid: row.coolify_app_uuid,
    baseCommit: row.base_commit,
    status: row.status === 'ready' ? 'ready' : row.status === 'creating' ? 'creating' : 'error',
    statusDetail: row.status === 'error' ? row.status_detail : null,
  };
}

function secondaryOf(row: RepoRow): WorkspaceRepo {
  return {
    id: row.id,
    principal: false,
    path: row.slug,
    repoUrl: row.repo_url,
    role: row.role,
    previewBranch: row.preview_branch,
    coolifyAppUuid: row.coolify_app_uuid,
    baseCommit: row.base_commit,
    status: row.status === 'removed' ? 'error' : row.status,
    statusDetail: row.status_detail,
  };
}

export function repoDto(repo: WorkspaceRepo): ProjectRepoDto {
  return {
    id: repo.id,
    principal: repo.principal,
    path: repo.path,
    repoUrl: repo.repoUrl,
    role: repo.role,
    previewBranch: repo.previewBranch,
    coolifyAppUuid: repo.coolifyAppUuid,
    status: repo.status,
    statusDetail: repo.statusDetail,
  };
}

export type RepoStore = ReturnType<typeof createRepoStore>;

export function createRepoStore(db: Database, vault?: Vault) {
  const principal = db.prepare<[string], PrincipalRow>(
    `SELECT id, principal_folder, repo_url, repo_role, preview_branch, coolify_app_uuid,
            base_commit, status, status_detail FROM projects WHERE id = ?`,
  );
  const secondaries = db.prepare<[string], RepoRow>(
    `SELECT ${REPO_COLUMNS} FROM project_repos
     WHERE project_id = ? AND status != 'removed' ORDER BY created_at, rowid`,
  );
  const allSecondaries = db.prepare<[], RepoRow>(
    `SELECT ${REPO_COLUMNS} FROM project_repos WHERE status != 'removed'
     ORDER BY created_at, rowid`,
  );
  const oneSecondary = db.prepare<[string, string], RepoRow>(
    `SELECT ${REPO_COLUMNS} FROM project_repos
     WHERE project_id = ? AND id = ? AND status != 'removed'`,
  );
  const tokenOf = db.prepare<[string, string], TokenRow>(
    `SELECT token_ciphertext, token_iv, token_auth_tag, token_key_version FROM project_repos
     WHERE project_id = ? AND id = ? AND status != 'removed'`,
  );
  const principalToken = db.prepare<
    [string],
    {
      ciphertext: Buffer;
      iv: Buffer;
      auth_tag: Buffer;
      key_version: number;
    }
  >('SELECT ciphertext, iv, auth_tag, key_version FROM credentials WHERE project_id = ?');
  const insert = db.prepare(
    `INSERT INTO project_repos (id, project_id, slug, role, repo_url, preview_branch,
       coolify_app_uuid, token_ciphertext, token_iv, token_auth_tag, token_key_version,
       github_token_id)
     VALUES (@id, @projectId, @slug, @role, @repoUrl, @previewBranch, @coolifyAppUuid,
       @ciphertext, @iv, @authTag, @keyVersion,
       (SELECT id FROM github_tokens WHERE id = @githubTokenId))`,
  );
  const principalTrigger = db.prepare<[string], { deploy_trigger: DeployTrigger }>(
    'SELECT deploy_trigger FROM projects WHERE id = ?',
  );
  const secondaryTrigger = db.prepare<[string, string], { deploy_trigger: DeployTrigger }>(
    'SELECT deploy_trigger FROM project_repos WHERE project_id = ? AND id = ?',
  );
  const setPrincipalApp = db.prepare<[string | null, DeployTrigger, string]>(
    'UPDATE projects SET coolify_app_uuid = ?, deploy_trigger = ? WHERE id = ?',
  );
  const setSecondaryApp = db.prepare<[string | null, DeployTrigger, string, string]>(
    `UPDATE project_repos SET coolify_app_uuid = ?, deploy_trigger = ?,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE project_id = ? AND id = ? AND status != 'removed'`,
  );
  const setPrincipalFolder = db.prepare<[string | null, string]>(
    'UPDATE projects SET principal_folder = ? WHERE id = ?',
  );
  const setPrincipalBase = db.prepare<[string | null, string]>(
    'UPDATE projects SET base_commit = ? WHERE id = ?',
  );
  const setSecondaryBase = db.prepare<[string | null, string, string]>(
    'UPDATE project_repos SET base_commit = ? WHERE project_id = ? AND id = ?',
  );
  const setSecondaryStatus = db.prepare<[RepoStatus, string | null, string, string]>(
    `UPDATE project_repos SET status = ?, status_detail = ?,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE project_id = ? AND id = ? AND status != 'removed'`,
  );
  const markRemoved = db.prepare<[string, string]>(
    `UPDATE project_repos SET status = 'removed', token_ciphertext = NULL, token_iv = NULL,
       token_auth_tag = NULL, token_key_version = NULL, github_token_id = NULL,
       removed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE project_id = ? AND id = ? AND status != 'removed'`,
  );
  const deleteFailed = db.prepare<[string, string]>(
    "DELETE FROM project_repos WHERE project_id = ? AND id = ? AND status = 'error'",
  );
  const forgetTokens = db.prepare<[string]>(
    `UPDATE project_repos SET token_ciphertext = NULL, token_iv = NULL, token_auth_tag = NULL,
       token_key_version = NULL, github_token_id = NULL WHERE project_id = ?`,
  );
  const principalLink = db.prepare<[string], { id: string | null }>(
    'SELECT github_token_id AS id FROM credentials WHERE project_id = ?',
  );
  const updateSettings = db.prepare(
    `UPDATE project_repos SET role = @role, preview_branch = @previewBranch,
       coolify_app_uuid = @coolifyAppUuid, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE project_id = @projectId AND id = @id AND status != 'removed'`,
  );

  function list(projectId: string): WorkspaceRepo[] {
    const row = principal.get(projectId);
    if (!row) return [];
    return [principalOf(row), ...secondaries.all(projectId).map(secondaryOf)];
  }

  return {
    list,

    /** Secondary repos of every project, grouped (for the project list). */
    secondariesByProject(): Map<string, WorkspaceRepo[]> {
      const byProject = new Map<string, WorkspaceRepo[]>();
      for (const row of allSecondaries.all()) {
        const repos = byProject.get(row.project_id) ?? [];
        repos.push(secondaryOf(row));
        byProject.set(row.project_id, repos);
      }
      return byProject;
    },

    get(projectId: string, repoId: string): WorkspaceRepo | undefined {
      if (repoId === MAIN_REPO_ID) {
        const row = principal.get(projectId);
        return row ? principalOf(row) : undefined;
      }
      const row = oneSecondary.get(projectId, repoId);
      return row ? secondaryOf(row) : undefined;
    },

    /** The repo's GitHub token, decrypted only for a clone, fetch or push. */
    token(projectId: string, repoId: string): string {
      if (!vault) throw new Error('no vault: tokens cannot be read');
      if (repoId === MAIN_REPO_ID) {
        const row = principalToken.get(projectId);
        if (!row) throw new Error('the project has no token');
        return vault.decrypt(
          {
            ciphertext: row.ciphertext,
            iv: row.iv,
            authTag: row.auth_tag,
            keyVersion: row.key_version,
          },
          projectId,
        );
      }
      const row = tokenOf.get(projectId, repoId);
      if (!row?.token_ciphertext || !row.token_iv || !row.token_auth_tag) {
        throw new Error('the repo has no token');
      }
      return vault.decrypt(
        {
          ciphertext: row.token_ciphertext,
          iv: row.token_iv,
          authTag: row.token_auth_tag,
          keyVersion: row.token_key_version ?? 1,
        },
        repoTokenAad(projectId, repoId),
      );
    },

    /** The saved token the principal's came from, if any (F16). */
    principalTokenId: (projectId: string): string | null =>
      principalLink.get(projectId)?.id ?? null,

    insert(repo: NewRepo): void {
      if (!vault) throw new Error('no vault: tokens cannot be stored');
      const secret = vault.encrypt(repo.token, repoTokenAad(repo.projectId, repo.id));
      insert.run({
        id: repo.id,
        projectId: repo.projectId,
        slug: repo.slug,
        role: repo.role,
        repoUrl: repo.repoUrl,
        previewBranch: repo.previewBranch,
        coolifyAppUuid: repo.coolifyAppUuid,
        ciphertext: secret.ciphertext,
        iv: secret.iv,
        authTag: secret.authTag,
        keyVersion: secret.keyVersion,
        githubTokenId: repo.githubTokenId ?? null,
      });
    },

    /** Who tells Coolify to deploy after a Publish of this repo (F20). */
    deployTrigger(projectId: string, repoId: string): DeployTrigger {
      const row =
        repoId === MAIN_REPO_ID
          ? principalTrigger.get(projectId)
          : secondaryTrigger.get(projectId, repoId);
      return row?.deploy_trigger ?? 'webhook';
    },

    /** The Coolify app of a repo, set by DevPod after creating it (F20), and how it deploys. */
    setCoolifyApp(
      projectId: string,
      repoId: string,
      appUuid: string | null,
      trigger: DeployTrigger,
    ): void {
      if (repoId === MAIN_REPO_ID) setPrincipalApp.run(appUuid, trigger, projectId);
      else setSecondaryApp.run(appUuid, trigger, projectId, repoId);
    },

    /** Where the first repo lives in the project folder (null: it is the project folder). */
    setPrincipalFolder(projectId: string, folder: string | null): void {
      setPrincipalFolder.run(folder, projectId);
    },

    setBase(projectId: string, repoId: string, commit: string | null): void {
      if (repoId === MAIN_REPO_ID) setPrincipalBase.run(commit, projectId);
      else setSecondaryBase.run(commit, projectId, repoId);
    },

    setStatus(projectId: string, repoId: string, status: RepoStatus, detail: string | null): void {
      setSecondaryStatus.run(status, detail, projectId, repoId);
    },

    updateSettings(
      projectId: string,
      repoId: string,
      settings: { role: RepoRole; previewBranch: string; coolifyAppUuid: string | null },
    ): void {
      updateSettings.run({ projectId, id: repoId, ...settings });
    },

    /** The repo leaves the project: its token is erased; the row stays for the history. */
    markRemoved(projectId: string, repoId: string): void {
      markRemoved.run(projectId, repoId);
    },

    /** A repo whose clone failed: its row goes, and its folder name is free again. */
    deleteFailed(projectId: string, repoId: string): void {
      deleteFailed.run(projectId, repoId);
    },

    /** Archiving the project: no token of it stays. */
    forgetTokens(projectId: string): void {
      forgetTokens.run(projectId);
    },
  };
}
