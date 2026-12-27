import type { Database } from 'better-sqlite3';
import { MAIN_REPO_ID } from '@devpod/shared';
import type { RepoStore } from '../projects/repos.js';
import type { CoolifyAdmin } from './coolifyAdmin.js';

export type RollbackErrorCode =
  'publish_not_found' | 'not_deployable' | 'no_app' | 'no_connection' | 'invalid_commit';

export class RollbackError extends Error {
  override name = 'RollbackError';
  constructor(readonly code: RollbackErrorCode) {
    super(code);
  }
}

export interface RollbackDeps {
  db: Database;
  store: Pick<RepoStore, 'get'>;
  /** The client of the saved Coolify connection (it can change things), or null. */
  admin: () => CoolifyAdmin | null;
  /** Follows the deploy of `commit` and announces its changes. */
  watch: (projectId: string, commit: string, repo: string) => void;
}

export interface RollbackResult {
  repo: string;
  commit: string;
  /**
   * `rollback`: an earlier version is now deployed and pinned. `latest`: the newest publish was
   * chosen, so the app follows its branch again.
   */
  mode: 'rollback' | 'latest';
}

/** What Coolify is told to build: a published commit, or "the branch's newest". */
const SHA = /^[0-9a-f]{7,64}$/i;

export interface Rollback {
  /** Deploys the commit of a publish of the project (F30). */
  deploy(projectId: string, publishId: string): Promise<RollbackResult>;
  /** Whether Coolify is pinned to an older commit for this repo. */
  isPinned(projectId: string, repo: string): boolean;
  /** Forgets the pin (the app follows its branch again). */
  clear(projectId: string, repo: string): void;
}

/**
 * Rollback to an earlier published commit (F30). It does not touch Git or the project's folder:
 * it tells Coolify to build that commit of the repo (`git_commit_sha` of the app, then a deploy).
 * Only the commits of this project's own successful publishes can be chosen, never an arbitrary
 * one. While pinned, the app would keep building that commit, so the next Publish (or choosing
 * the newest publish) puts the app back on its branch.
 */
export function createRollback(deps: RollbackDeps): Rollback {
  const { db } = deps;
  const publish = db.prepare<
    [string, string],
    { repo_id: string | null; commit_sha: string | null; status: string }
  >('SELECT repo_id, commit_sha, status FROM publishes WHERE id = ? AND project_id = ?');
  const latest = db.prepare<[string, string | null], { commit_sha: string }>(
    `SELECT commit_sha FROM publishes
     WHERE project_id = ? AND repo_id IS ? AND status = 'pushed' AND commit_sha IS NOT NULL
     ORDER BY created_at DESC, rowid DESC LIMIT 1`,
  );
  const pinned = db.prepare<[string, string], { commit_sha: string }>(
    'SELECT commit_sha FROM deploy_pins WHERE project_id = ? AND repo_id = ?',
  );
  const pin = db.prepare(
    `INSERT INTO deploy_pins (project_id, repo_id, commit_sha) VALUES (?, ?, ?)
     ON CONFLICT (project_id, repo_id) DO UPDATE SET commit_sha = excluded.commit_sha,
       created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
  );
  const unpin = db.prepare('DELETE FROM deploy_pins WHERE project_id = ? AND repo_id = ?');

  return {
    async deploy(projectId, publishId) {
      const row = publish.get(publishId, projectId);
      if (!row) throw new RollbackError('publish_not_found');
      if (row.status !== 'pushed' || !row.commit_sha) throw new RollbackError('not_deployable');
      if (!SHA.test(row.commit_sha)) throw new RollbackError('invalid_commit');
      const repo = row.repo_id ?? MAIN_REPO_ID;
      const appUuid = deps.store.get(projectId, repo)?.coolifyAppUuid;
      if (!appUuid) throw new RollbackError('no_app');
      const admin = deps.admin();
      if (!admin) throw new RollbackError('no_connection');

      const newest = latest.get(projectId, row.repo_id)?.commit_sha;
      const isNewest = newest !== undefined && newest === row.commit_sha;
      if (isNewest) {
        // Back on the branch: Coolify builds whatever is newest on it.
        await admin.pinCommit(appUuid, 'HEAD');
        unpin.run(projectId, repo);
      } else {
        await admin.pinCommit(appUuid, row.commit_sha);
        // Coolify is pinned from here on, whatever happens with the deploy.
        pin.run(projectId, repo, row.commit_sha);
      }
      await admin.deploy(appUuid);
      deps.watch(projectId, row.commit_sha, repo);
      return { repo, commit: row.commit_sha, mode: isNewest ? 'latest' : 'rollback' };
    },

    isPinned: (projectId, repo) => pinned.get(projectId, repo) !== undefined,
    clear: (projectId, repo) => void unpin.run(projectId, repo),
  };
}
