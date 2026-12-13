import type { Database } from 'better-sqlite3';
import type { DiffSummary, FileDiff } from '@devpod/shared';
import type { TurnQueue } from '../agent/queue.js';
import { DiffError, diffSummary, discardChanges, fileDiff } from '../git/diff.js';
import { UnsafeRepoError } from '../git/project.js';
import type { ProjectPaths } from './paths.js';

export type ChangesErrorCode =
  | 'project_not_found'
  | 'project_not_ready'
  | 'project_busy'
  | 'file_not_changed'
  | 'base_missing'
  | 'unsafe_repo'
  | 'changed_since_review';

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
}

export interface ProjectChangesDeps {
  db: Database;
  paths: ProjectPaths;
  /** The turn queue: git on a project folder runs in its slot, never beside a turn. */
  queue: TurnQueue;
  /** After discard (and publish): tell the open chats. */
  onChanged?: (projectId: string, diff: DiffSummary) => void;
}

interface ProjectRow {
  slug: string;
  status: string;
  base_commit: string | null;
}

export function createProjectChanges(deps: ProjectChangesDeps): ProjectChanges {
  const { db, paths, queue } = deps;
  const project = db.prepare<[string], ProjectRow>(
    'SELECT slug, status, base_commit FROM projects WHERE id = ?',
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
      dir: paths.projectDir(slug),
      // Projects created before base_commit existed start from their HEAD.
      base: row.base_commit ?? 'HEAD',
      resolve: (relativePath: string) => paths.resolveInProject(slug, relativePath),
    };
  }

  const busy = (projectId: string) =>
    queue.isBusy(projectId) || queue.waiting(projectId).length > 0;

  /** Runs `work` in the project's queue slot; refuses instead of waiting behind a turn. */
  async function exclusive<T>(projectId: string, work: () => Promise<T>): Promise<T> {
    mustReady(projectId);
    if (busy(projectId)) throw new ChangesError('project_busy', 'a turn is running');
    try {
      return await queue.enqueue(projectId, work).promise;
    } catch (error) {
      if (error instanceof DiffError) {
        throw new ChangesError('base_missing', 'the base commit no longer exists');
      }
      if (error instanceof UnsafeRepoError) throw new ChangesError('unsafe_repo', error.message);
      throw error;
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
  };
}
