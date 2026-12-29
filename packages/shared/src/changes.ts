import { z } from 'zod';

export const fileChangeStatusSchema = z.enum([
  'added',
  'modified',
  'deleted',
  'renamed',
  'typechange',
]);
export type FileChangeStatus = z.infer<typeof fileChangeStatusSchema>;

/** One changed file against the last published commit. Paths are relative to the project. */
export const fileChangeSchema = z.object({
  path: z.string(),
  /** Previous path of a renamed file. */
  oldPath: z.string().nullable(),
  status: fileChangeStatusSchema,
  /** Null for binary files. */
  additions: z.number().int().nullable(),
  deletions: z.number().int().nullable(),
  binary: z.boolean(),
  /** Not yet known to git (a new file Claude created). */
  untracked: z.boolean(),
  /**
   * Repo of the file in a project with several repos (F5): absent for the principal. The
   * path (and oldPath) then start with the repo's folder.
   */
  repo: z.string().optional(),
});
export type FileChange = z.infer<typeof fileChangeSchema>;

/** The changes of one repo of a workspace (F5): its files are in the summary's list. */
export const repoDiffSchema = z.object({
  /** MAIN_REPO_ID for the principal. */
  repo: z.string(),
  /** Folder of the repo in the project: '' for the principal. */
  path: z.string(),
  base: z.string(),
  /** What Discard and Publish of only this repo send back. */
  version: z.string(),
  files: z.number().int(),
  additions: z.number().int(),
  deletions: z.number().int(),
});
export type RepoDiff = z.infer<typeof repoDiffSchema>;

export const diffSummarySchema = z.object({
  /** Commit the changes are measured from: the last published one. */
  base: z.string(),
  /**
   * Identifies exactly this set of changes. Discard and Publish send it back, so they act
   * on what was reviewed and not on something that changed since.
   */
  version: z.string(),
  files: z.array(fileChangeSchema),
  additions: z.number().int(),
  deletions: z.number().int(),
  /** Only in a project with several repos: each one, the principal first. */
  repos: z.array(repoDiffSchema).optional(),
});
export type DiffSummary = z.infer<typeof diffSummarySchema>;

export const fileDiffSchema = z.object({
  path: z.string(),
  /** Unified diff (git format); empty for binary files. */
  patch: z.string(),
  binary: z.boolean(),
  /** The patch was cut at the size limit. */
  truncated: z.boolean(),
});
export type FileDiff = z.infer<typeof fileDiffSchema>;

export const publishInputSchema = z.object({
  /** Version of the reviewed diff: nothing else gets published. */
  version: z.string().min(1).max(128),
  message: z.string().trim().min(1, 'Escribe un mensaje para el commit').max(5000),
  /** Only this repo (then `version` is the repo's). Absent: every repo with changes. */
  repo: z.string().min(1).max(64).optional(),
});
export type PublishInput = z.infer<typeof publishInputSchema>;

/** What happened to one repo of a publish (F5): repos are not pushed atomically. */
export const repoPublishResultSchema = z.object({
  repo: z.string(),
  path: z.string(),
  branch: z.string(),
  status: z.enum(['pushed', 'failed']),
  commit: z.string().nullable(),
  /** Why it failed, in Spanish and without the token. */
  error: z.string().nullable(),
});
export type RepoPublishResult = z.infer<typeof repoPublishResultSchema>;

export const publishResultSchema = z.object({
  /** The pushed commit: the principal's, or else the first repo pushed; null if none was. */
  commit: z.string().nullable(),
  branch: z.string(),
  diff: diffSummarySchema,
  /** Only in a project with several repos: one entry per repo that had changes. */
  repos: z.array(repoPublishResultSchema).optional(),
});
export type PublishResult = z.infer<typeof publishResultSchema>;

/** One publish of a project (GET /api/projects/:id/publishes), newest first. */
export const publishRecordSchema = z.object({
  id: z.string(),
  branch: z.string(),
  /** The pushed commit; null when the push failed before it. */
  commit: z.string().nullable(),
  message: z.string(),
  status: z.enum(['pending', 'pushed', 'failed']),
  /** Why the push failed, without the token. */
  error: z.string().nullable(),
  /** Last known deploy state in Coolify, while or after it was watched. */
  deployStatus: z.enum(['building', 'running', 'failed']).nullable(),
  createdAt: z.string(),
  /** Repo pushed (F5): MAIN_REPO_ID for the principal. */
  repo: z.string().optional(),
  /** Its folder in the project: '' for the principal. */
  repoPath: z.string().optional(),
  /** This version can be deployed again in Coolify (F30): pushed, and the repo has an app. */
  canRollback: z.boolean().optional(),
  /** Coolify is serving this version because of a rollback (F30), not the newest. */
  rolledBack: z.boolean().optional(),
});
export type PublishRecord = z.infer<typeof publishRecordSchema>;

/** POST /api/projects/:id/publishes/:publishId/rollback (F30). */
export const rollbackResultSchema = z.object({
  repo: z.string(),
  commit: z.string(),
  /** `latest`: the newest publish was chosen, so the app follows its branch again. */
  mode: z.enum(['rollback', 'latest']),
});
export type RollbackResult = z.infer<typeof rollbackResultSchema>;

export const commitSuggestionSchema = z.object({ message: z.string() });

/** What "Traer cambios de GitHub" found in one repo (F8-01). */
export const repoSyncResultSchema = z.object({
  repo: z.string(),
  /** Its folder in the project: '' for the principal. */
  path: z.string(),
  branch: z.string(),
  /**
   * - no_remote_branch: GitHub has no such branch yet.
   * - up_to_date: everything on GitHub was already here.
   * - fast_forwarded: the folder moved to GitHub's commit (nothing local was missing there).
   * - rebased: the local commits were put on top of GitHub's (a rebase, F42).
   * - needs_merge: both sides have commits (or the rebase hit conflicts): the AI solves it in a chat turn.
   * - failed: GitHub could not be read (`error` says why, without the token).
   */
  status: z.enum([
    'no_remote_branch',
    'up_to_date',
    'fast_forwarded',
    'rebased',
    'needs_merge',
    'failed',
  ]),
  /** GitHub's commit, when it was read. */
  upstream: z.string().nullable(),
  /** Commits on GitHub that were missing here. */
  behind: z.number().int().nonnegative(),
  error: z.string().nullable(),
});
export type RepoSyncResult = z.infer<typeof repoSyncResultSchema>;

export const syncResultSchema = z.object({
  repos: z.array(repoSyncResultSchema),
  /** The conversation where Claude merges (needs_merge), or null when none was needed. */
  sessionId: z.string().nullable(),
  diff: diffSummarySchema,
});
export type SyncResult = z.infer<typeof syncResultSchema>;
