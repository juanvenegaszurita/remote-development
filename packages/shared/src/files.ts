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
