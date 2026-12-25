import { z } from 'zod';

/** Text of a file beyond this is cut. */
export const FILE_TEXT_LIMIT = 512 * 1024;
/** Images beyond this are not sent. */
export const FILE_IMAGE_LIMIT = 5 * 1024 * 1024;
/** Entries listed per folder. */
export const FOLDER_ENTRY_LIMIT = 2000;

export const fileEntrySchema = z.object({
  name: z.string(),
  /** blocked: a link out of the project, or something that is neither a file nor a folder. */
  type: z.enum(['dir', 'file', 'blocked']),
});
export type FileEntry = z.infer<typeof fileEntrySchema>;

/** GET /api/projects/:id/files?path=: one folder, folders first. Never has `.git`. */
export const folderListingSchema = z.object({
  /** Relative to the project, '' for its folder. */
  path: z.string(),
  entries: z.array(fileEntrySchema),
  truncated: z.boolean(),
});
export type FolderListing = z.infer<typeof folderListingSchema>;

/** GET /api/projects/:id/files/content?path= */
export const fileContentSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('text'),
    path: z.string(),
    size: z.number().int(),
    text: z.string(),
    truncated: z.boolean(),
    /** The file can be edited here (F26): read whole, valid UTF-8, no binary content. */
    editable: z.boolean().default(false),
    /** Identifies this state of the file; the save sends it back to detect a change. */
    version: z.string().default(''),
  }),
  z.object({
    kind: z.literal('image'),
    path: z.string(),
    size: z.number().int(),
    mediaType: z.enum([
      'image/png',
      'image/jpeg',
      'image/gif',
      'image/webp',
      'image/avif',
      'image/bmp',
      'image/x-icon',
    ]),
    /** Base64. */
    data: z.string(),
  }),
  /** Nothing to show: a binary file, or an image over the limit. */
  z.object({
    kind: z.literal('binary'),
    path: z.string(),
    size: z.number().int(),
    reason: z.enum(['binary', 'too_large']),
  }),
]);
export type FileContent = z.infer<typeof fileContentSchema>;
export type ImageMediaType = Extract<FileContent, { kind: 'image' }>['mediaType'];

/** Largest text the editor saves (F26). */
export const FILE_EDIT_LIMIT = FILE_TEXT_LIMIT;

/** PUT /api/projects/:id/files/content: the new text of a file that was opened for editing. */
export const writeFileInputSchema = z.object({
  path: z.string().min(1).max(4096),
  text: z.string(),
  /** The `version` the file had when it was opened. */
  version: z.string().max(200),
  /** Save even if the file changed since (the user saw the conflict and chose to). */
  force: z.boolean().optional(),
});
export type WriteFileInput = z.infer<typeof writeFileInputSchema>;

/** POST /api/projects/:id/files: a new empty file or folder (F28). */
export const createEntryInputSchema = z.object({
  path: z.string().min(1).max(4096),
  type: z.enum(['file', 'dir']),
});
export type CreateEntryInput = z.infer<typeof createEntryInputSchema>;

/** PATCH /api/projects/:id/files: rename or move (F28). */
export const renameEntryInputSchema = z.object({
  path: z.string().min(1).max(4096),
  to: z.string().min(1).max(4096),
});
export type RenameEntryInput = z.infer<typeof renameEntryInputSchema>;

/** What the three changes answer: the path that now exists (or was deleted). */
export const entryResultSchema = z.object({ path: z.string() });

export const writeFileResultSchema = z.object({
  path: z.string(),
  size: z.number().int(),
  version: z.string(),
});
export type WriteFileResult = z.infer<typeof writeFileResultSchema>;
