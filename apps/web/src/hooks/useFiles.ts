import { useEffect, useState } from 'react';
import {
  fileContentSchema,
  folderListingSchema,
  entryResultSchema,
  writeFileResultSchema,
  type FileContent,
  type FolderListing,
  type WriteFileResult,
} from '@devpod/shared';
import { z } from 'zod';
import { api, ApiError } from '../api.js';

export type Loaded<T> =
  { status: 'loading' } | { status: 'ready'; data: T } | { status: 'error'; message: string };

/** GET `url`; a new `version` asks again, showing the previous answer meanwhile. */
function useLoaded<T>(url: string, schema: z.ZodType<T>, version: number): Loaded<T> {
  const [state, setState] = useState<{ url: string; value: Loaded<T> } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const finish = (value: Loaded<T>) => {
      if (!controller.signal.aborted) setState({ url, value });
    };
    api(url, schema, { signal: controller.signal }).then(
      (data) => finish({ status: 'ready', data }),
      (error: unknown) =>
        finish({
          status: 'error',
          message: error instanceof ApiError ? error.message : 'No se pudo leer.',
        }),
    );
    return () => controller.abort();
  }, [url, schema, version]);
  return state?.url === url ? state.value : { status: 'loading' };
}

const filesUrl = (projectId: string) => `/api/projects/${encodeURIComponent(projectId)}/files`;

/**
 * Where a file of the project is downloaded from (F25). It is a link, not a fetch: the browser
 * saves the file as it arrives, however big it is, with the session it already has.
 */
export const downloadUrl = (projectId: string, path: string): string =>
  `${filesUrl(projectId)}/download?path=${encodeURIComponent(path)}`;

/** Saves the text of an existing file (F26). `base` is the version the edits started from. */
export const saveFile = (
  projectId: string,
  path: string,
  text: string,
  base: string,
  force: boolean,
): Promise<WriteFileResult> =>
  api(`${filesUrl(projectId)}/content`, writeFileResultSchema, {
    method: 'PUT',
    body: { path, text, version: base, ...(force ? { force: true } : {}) },
  });

/** New empty file or folder (F28). Resolves with its path. */
export const createEntry = (
  projectId: string,
  path: string,
  type: 'file' | 'dir',
): Promise<string> =>
  api(filesUrl(projectId), entryResultSchema.extend({ type: z.enum(['file', 'dir']) }), {
    method: 'POST',
    body: { path, type },
  }).then((result) => result.path);

/** Rename or move a file or folder (F28). Resolves with the new path. */
export const renameEntry = (projectId: string, path: string, to: string): Promise<string> =>
  api(filesUrl(projectId), entryResultSchema, { method: 'PATCH', body: { path, to } }).then(
    (result) => result.path,
  );

/** Delete a file, a link or a folder with what is inside (F28). */
export const deleteEntry = (projectId: string, path: string): Promise<void> =>
  api(`${filesUrl(projectId)}?path=${encodeURIComponent(path)}`, entryResultSchema, {
    method: 'DELETE',
  }).then(() => undefined);

export const useFolder = (
  projectId: string,
  path: string,
  version: number,
): Loaded<FolderListing> =>
  useLoaded(
    `${filesUrl(projectId)}?path=${encodeURIComponent(path)}`,
    folderListingSchema,
    version,
  );

export const useFile = (projectId: string, path: string, version: number): Loaded<FileContent> =>
  useLoaded(
    `${filesUrl(projectId)}/content?path=${encodeURIComponent(path)}`,
    fileContentSchema,
    version,
  );
