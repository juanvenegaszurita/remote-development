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
});
export type FileChange = z.infer<typeof fileChangeSchema>;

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
});
export type PublishInput = z.infer<typeof publishInputSchema>;

export const publishResultSchema = z.object({
  commit: z.string(),
  branch: z.string(),
  diff: diffSummarySchema,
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
});
export type PublishRecord = z.infer<typeof publishRecordSchema>;

export const commitSuggestionSchema = z.object({ message: z.string() });
