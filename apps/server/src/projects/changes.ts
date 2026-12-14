import { randomUUID } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { CommitMessageSuggester } from '../agent/suggest.js';
import type { Vault } from '../credentials/vault.js';
import { redact } from '../git/exec.js';
import { PublishError, publishProject, type PublishErrorCode } from '../git/publish.js';
import type { DiffSummary, FileDiff, PublishRecord } from '@devpod/shared';
import type { TurnQueue } from '../agent/queue.js';
import { DiffError, diffSummary, discardChanges, fileDiff } from '../git/diff.js';
import { openProjectGit, UnsafeRepoError } from '../git/project.js';
import type { ProjectPaths } from './paths.js';

export type ChangesErrorCode =
  | 'project_not_found'
  | 'project_not_ready'
  | 'project_busy'
  | 'file_not_changed'
  | 'base_missing'
  | 'unsafe_repo'
  | 'changed_since_review'
  | 'publish_unavailable'
  | 'suggest_failed';

export class ChangesError extends Error {
  override name = 'ChangesError';
  constructor(
    readonly code: ChangesErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface ProjectChanges {
  /**
   * What changed since the last publish. While Claude works, the one measured after the
   * last turn (git never runs on the folder while a turn runs).
   */
  summary(projectId: string): Promise<DiffSummary>;
  /** Measures again. Only from inside the project's queue slot (afterTurn). */
  refreshInSlot(projectId: string): Promise<DiffSummary>;
  /** The patch of one file of the summary. */
  file(projectId: string, path: string): Promise<FileDiff>;
  /** Drops every change since the last publish, if they are still the reviewed `version`. */
  discard(projectId: string, version: string): Promise<DiffSummary>;
  /**
   * Commits the reviewed changes (if still `version`) and pushes them to the preview branch.
   * Throws PublishError for git outcomes (nothing to publish, diverged branch, rejected...).
   */
  publish(
    projectId: string,
    input: { version: string; message: string },
  ): Promise<{ commit: string; branch: string; diff: DiffSummary }>;
  /** A commit message Claude suggests for the current changes. */
  suggestMessage(projectId: string): Promise<string>;
  /** The project's publishes, newest first (failed ones too). */
  history(projectId: string, limit?: number): PublishRecord[];
}

const FAILURE_TEXT: Record<PublishErrorCode, string> = {
  nothing_to_publish: 'No había cambios para publicar',
  invalid_branch: 'La rama de preview no es un nombre válido',
  invalid_message: 'El mensaje del commit no es válido',
  preview_diverged: 'La rama en GitHub tiene commits que no están aquí (no se forzó)',
  push_rejected: 'GitHub rechazó el push',
  push_failed: 'No se pudo subir a GitHub',
};

/** Text of the changes sent to Claude for the commit message suggestion. */
const SUGGEST_CONTEXT_BYTES = 24 * 1024;

export interface ProjectChangesDeps {
  db: Database;
  paths: ProjectPaths;
  /** The turn queue: git on a project folder runs in its slot, never beside a turn. */
  queue: TurnQueue;
  /** After discard (and publish): tell the open chats. */
  onChanged?: (projectId: string, diff: DiffSummary) => void;
  /** For Publish: the project token is decrypted only for the push. */
  vault?: Vault;
  author?: { name: string; email: string };
  suggest?: CommitMessageSuggester;
  /** After a successful push. */
  onPublished?: (projectId: string, commit: string) => void;
  /**
   * After a successful push, in the project's queue slot: the graph Claude queries follows
   * what was published. Its errors go to onError; the publish already succeeded.
   */
  rebuildGraph?: (projectDir: string) => Promise<void>;
  onError?: (error: unknown, context: string) => void;
}

interface ProjectRow {
  slug: string;
  status: string;
  base_commit: string | null;
  repo_url: string;
  preview_branch: string;
}

interface CredentialRow {
  ciphertext: Buffer;
  iv: Buffer;
  auth_tag: Buffer;
  key_version: number;
}

export function createProjectChanges(deps: ProjectChangesDeps): ProjectChanges {
  const { db, paths, queue } = deps;
  const project = db.prepare<[string], ProjectRow>(
    'SELECT slug, status, base_commit, repo_url, preview_branch FROM projects WHERE id = ?',
  );
  const credential = db.prepare<[string], CredentialRow>(
    'SELECT ciphertext, iv, auth_tag, key_version FROM credentials WHERE project_id = ?',
  );
  const setBase = db.prepare<[string, string]>('UPDATE projects SET base_commit = ? WHERE id = ?');
  const recordPublish = db.prepare<
    [string, string, string, string | null, string, string, string | null]
  >(
    `INSERT INTO publishes (id, project_id, branch, commit_sha, message, status, error)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  // The feature a Spec-Driven project worked on last: Publish pushes its branch too.
  const featureBranch = db.prepare<[string], { branch: string }>(
    `SELECT branch FROM workflow_runs WHERE project_id = ? AND branch IS NOT NULL
     ORDER BY updated_at DESC, rowid DESC LIMIT 1`,
  );
  const publishes = db.prepare<
    [string, number],
    {
      id: string;
      branch: string;
      commit_sha: string | null;
      message: string;
      status: PublishRecord['status'];
      error: string | null;
      deploy_status: PublishRecord['deployStatus'];
      created_at: string;
    }
  >(
    `SELECT id, branch, commit_sha, message, status, error, deploy_status, created_at
     FROM publishes WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`,
  );
  const cache = new Map<string, DiffSummary>();

  function mustReady(projectId: string) {
    const row = project.get(projectId);
    if (!row || row.status === 'archived') {
      throw new ChangesError('project_not_found', 'project not found');
    }
    if (row.status !== 'ready') throw new ChangesError('project_not_ready', 'project not ready');
    const slug = row.slug;
    return {
      row,
      dir: paths.projectDir(slug),
      // Projects created before base_commit existed start from their HEAD.
      base: row.base_commit ?? 'HEAD',
      resolve: (relativePath: string) => paths.resolveInProject(slug, relativePath),
    };
  }

  /** Jobs of this service in the queue, per project (short git reads and writes). */
  const own = new Map<string, number>();
  /** A turn of Claude is running or waiting: anything in the queue that is not ours. */
  const busy = (projectId: string) =>
    (queue.isBusy(projectId) ? 1 : 0) + queue.waiting(projectId).length > (own.get(projectId) ?? 0);

  /**
   * Runs `work` in the project's queue slot. Waits behind other git jobs of this service
   * (they are short) but refuses instead of waiting behind a turn.
   */
  async function exclusive<T>(projectId: string, work: () => Promise<T>): Promise<T> {
    mustReady(projectId);
    if (busy(projectId)) throw new ChangesError('project_busy', 'a turn is running');
    own.set(projectId, (own.get(projectId) ?? 0) + 1);
    try {
      return await queue.enqueue(projectId, work).promise;
    } catch (error) {
      if (error instanceof DiffError) {
        throw new ChangesError('base_missing', 'the base commit no longer exists');
      }
      if (error instanceof UnsafeRepoError) throw new ChangesError('unsafe_repo', error.message);
      throw error;
    } finally {
      const left = (own.get(projectId) ?? 1) - 1;
      if (left === 0) own.delete(projectId);
      else own.set(projectId, left);
    }
  }

  async function measure(projectId: string): Promise<DiffSummary> {
    const p = mustReady(projectId);
    const summary = await diffSummary(p.dir, p.base, p.resolve);
    cache.set(projectId, summary);
    return summary;
  }

  return {
    async summary(projectId) {
      mustReady(projectId);
      const cached = cache.get(projectId);
      if (busy(projectId) && cached) return cached;
      return exclusive(projectId, () => measure(projectId));
    },

    async refreshInSlot(projectId) {
      try {
        return await measure(projectId);
      } catch (error) {
        cache.delete(projectId);
        throw error;
      }
    },

    async file(projectId, path) {
      const p = mustReady(projectId);
      // The path from the request goes through paths.ts first; then it must be a change.
      await p.resolve(path);
      return exclusive(projectId, async () => {
        const summary = await measure(projectId);
        const change = summary.files.find((f) => f.path === path);
        if (!change) throw new ChangesError('file_not_changed', 'file has no changes');
        return fileDiff(p.dir, summary.base, change);
      });
    },

    async discard(projectId, version) {
      const p = mustReady(projectId);
      const after = await exclusive(projectId, async () => {
        const current = await measure(projectId);
        if (current.version !== version) {
          throw new ChangesError('changed_since_review', 'changes differ from the reviewed ones');
        }
        await discardChanges(p.dir, current.base);
        return measure(projectId);
      });
      deps.onChanged?.(projectId, after);
      return after;
    },

    async publish(projectId, input) {
      const p = mustReady(projectId);
      const { vault, author } = deps;
      const secret = credential.get(projectId);
      if (!vault || !author || !secret) {
        throw new ChangesError('publish_unavailable', 'publishing is not configured');
      }
      const branch = p.row.preview_branch;
      const result = await exclusive(projectId, async () => {
        const current = await measure(projectId);
        if (current.version !== input.version) {
          throw new ChangesError('changed_since_review', 'changes differ from the reviewed ones');
        }
        if (current.files.length === 0) {
          throw new PublishError('nothing_to_publish', 'nothing to publish');
        }
        // Decrypted right before the push and dropped with this scope.
        const token = vault.decrypt(
          {
            ciphertext: secret.ciphertext,
            iv: secret.iv,
            authTag: secret.auth_tag,
            keyVersion: secret.key_version,
          },
          projectId,
        );
        try {
          const pushed = await publishProject({
            dir: p.dir,
            base: current.base,
            message: input.message,
            author,
            remoteUrl: p.row.repo_url,
            branch,
            featureBranch: featureBranch.get(projectId)?.branch,
            token,
          });
          setBase.run(pushed.commit, projectId);
          recordPublish.run(
            randomUUID(),
            projectId,
            branch,
            pushed.commit,
            input.message,
            'pushed',
            null,
          );
          return { commit: pushed.commit, diff: await measure(projectId) };
        } catch (error) {
          // Shown in the history: in Spanish, never with the token.
          const detail =
            error instanceof PublishError
              ? `${FAILURE_TEXT[error.code]}${
                  error.code === 'push_failed' || error.code === 'push_rejected'
                    ? `: ${redact(error.message, [token])}`
                    : ''
                }`
              : error instanceof Error
                ? redact(error.message, [token])
                : 'error';
          recordPublish.run(
            randomUUID(),
            projectId,
            branch,
            null,
            input.message,
            'failed',
            detail.slice(0, 1000),
          );
          throw error;
        }
      });
      deps.onChanged?.(projectId, result.diff);
      deps.onPublished?.(projectId, result.commit);
      const { rebuildGraph } = deps;
      if (rebuildGraph) {
        // Not awaited: the publish answers now; the graph is ready a bit later.
        // Behind whatever is queued (a turn sent meanwhile goes first), counted as ours so
        // the diff does not take it for a turn of Claude.
        own.set(projectId, (own.get(projectId) ?? 0) + 1);
        queue
          .enqueue(projectId, () => rebuildGraph(p.dir))
          .promise.catch((error: unknown) => deps.onError?.(error, 'graphify rebuild'))
          .finally(() => {
            const left = (own.get(projectId) ?? 1) - 1;
            if (left === 0) own.delete(projectId);
            else own.set(projectId, left);
          });
      }
      return { ...result, branch };
    },

    history(projectId, limit = 50) {
      const row = project.get(projectId);
      if (!row || row.status === 'archived') {
        throw new ChangesError('project_not_found', 'project not found');
      }
      return publishes.all(projectId, Math.min(Math.max(limit, 1), 200)).map((p) => ({
        id: p.id,
        branch: p.branch,
        commit: p.commit_sha,
        message: p.message,
        status: p.status,
        error: p.error,
        deployStatus: p.deploy_status,
        createdAt: p.created_at,
      }));
    },

    async suggestMessage(projectId) {
      const p = mustReady(projectId);
      const { suggest } = deps;
      if (!suggest) throw new ChangesError('suggest_failed', 'no suggester');
      // Git in the slot; the call to Claude outside it (it reads nothing from the folder).
      const context = await exclusive(projectId, async () => {
        const summary = await measure(projectId);
        const project = await openProjectGit(p.dir);
        const recent = await project
          .run(['log', '-5', '--format=%s', summary.base])
          .catch(() => '');
        let text = `Recent commits:\n${recent.trim() || '(none)'}\n\nChanged files:\n`;
        text += summary.files
          .map((f) => `${f.status} ${f.path} (+${f.additions ?? '?'} -${f.deletions ?? '?'})`)
          .join('\n');
        text += '\n\nDiff:\n';
        for (const change of summary.files) {
          if (Buffer.byteLength(text) >= SUGGEST_CONTEXT_BYTES) break;
          const patch = await fileDiff(p.dir, summary.base, change, 8 * 1024);
          text += patch.binary ? `(binary file ${change.path})\n` : patch.patch;
        }
        return text.slice(0, SUGGEST_CONTEXT_BYTES);
      });
      try {
        return await suggest(p.dir, context);
      } catch {
        throw new ChangesError('suggest_failed', 'claude did not answer');
      }
    },
  };
}
