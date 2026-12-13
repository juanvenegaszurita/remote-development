import type { Database } from 'better-sqlite3';
import type { DiffSummary, FileDiff } from '@devpod/shared';
import { DiffError, diffSummary, fileDiff } from '../git/diff.js';
import type { ProjectPaths } from './paths.js';

export type ChangesErrorCode =
  'project_not_found' | 'project_not_ready' | 'file_not_changed' | 'base_missing';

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
  /** What changed since the last publish (or since the folder was set up). */
  summary(projectId: string): Promise<DiffSummary>;
  /** The patch of one file of the summary. */
  file(projectId: string, path: string): Promise<FileDiff>;
}

export interface ProjectChangesDeps {
  db: Database;
  paths: ProjectPaths;
}

interface ProjectRow {
  slug: string;
  status: string;
  base_commit: string | null;
}

export function createProjectChanges(deps: ProjectChangesDeps): ProjectChanges {
  const { db, paths } = deps;
  const project = db.prepare<[string], ProjectRow>(
    'SELECT slug, status, base_commit FROM projects WHERE id = ?',
  );

  function mustReady(projectId: string) {
    const row = project.get(projectId);
    if (!row || row.status === 'archived') {
      throw new ChangesError('project_not_found', 'project not found');
    }
    if (row.status !== 'ready') throw new ChangesError('project_not_ready', 'project not ready');
    const slug = row.slug;
    return {
      slug,
      dir: paths.projectDir(slug),
      // Projects created before base_commit existed start from their HEAD.
      base: row.base_commit ?? 'HEAD',
      resolve: (relativePath: string) => paths.resolveInProject(slug, relativePath),
    };
  }

  async function guard<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof DiffError) {
        throw new ChangesError('base_missing', 'the base commit no longer exists');
      }
      throw error;
    }
  }

  return {
    summary(projectId) {
      const p = mustReady(projectId);
      return guard(() => diffSummary(p.dir, p.base, p.resolve));
    },

    async file(projectId, path) {
      const p = mustReady(projectId);
      // The path from the request goes through paths.ts first; then it must be a change.
      await p.resolve(path);
      const summary = await guard(() => diffSummary(p.dir, p.base, p.resolve));
      const change = summary.files.find((f) => f.path === path);
      if (!change) throw new ChangesError('file_not_changed', 'file has no changes');
      return guard(() => fileDiff(p.dir, summary.base, change));
    },
  };
}
