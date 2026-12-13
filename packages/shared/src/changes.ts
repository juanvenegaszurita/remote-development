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
