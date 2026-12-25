import type { Dirent } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { basename, extname, join } from 'node:path';
import type { Database } from 'better-sqlite3';
import {
  FILE_IMAGE_LIMIT,
  FILE_TEXT_LIMIT,
  FOLDER_ENTRY_LIMIT,
  type FileContent,
  type FileEntry,
  type FolderListing,
  type ImageMediaType,
} from '@devpod/shared';
import type { ProjectPaths } from './paths.js';

export type FilesErrorCode =
  'project_not_found' | 'project_not_ready' | 'file_not_found' | 'not_a_folder' | 'not_a_file';

export class FilesError extends Error {
  override name = 'FilesError';
  constructor(readonly code: FilesErrorCode) {
    super(code);
  }
}

/** A file to hand over whole (F25): its name, its size and its bytes as a stream. */
export interface FileDownload {
  name: string;
  size: number;
  stream: Readable;
}

/** Reads the project's files for the explorer (F14). It never writes and never runs git. */
export interface ProjectFiles {
  list(projectId: string, path: string): Promise<FolderListing>;
  read(projectId: string, path: string): Promise<FileContent>;
  /**
   * Opens one file to download it, as it is (F25). It goes through the same checks as `read`:
   * only inside the project, never `.git`, no link that leaves the folder. The stream closes the
   * file when it ends or is cut.
   */
  download(projectId: string, path: string): Promise<FileDownload>;
}

const IMAGES: Readonly<Record<string, ImageMediaType>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
};

/** A NUL in this many first bytes means binary, as git decides it. */
const SNIFF_BYTES = 8000;

const errnoOf = (error: unknown): unknown =>
  typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;

/** The file system's "not there" as the explorer's own error. */
function translate(error: unknown): unknown {
  switch (errnoOf(error)) {
    case 'ENOENT':
    case 'ELOOP':
    case 'EACCES':
      return new FilesError('file_not_found');
    default:
      return error;
  }
}

/** "src//a/" -> "src/a"; "." and "" are the project folder. An absolute path stays so. */
const normalize = (path: string): string =>
  path.startsWith('/')
    ? path
    : path
        .split('/')
        .filter((segment) => segment !== '' && segment !== '.')
        .join('/');

const order = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

export function createProjectFiles(deps: { db: Database; paths: ProjectPaths }): ProjectFiles {
  const { paths } = deps;
  const find = deps.db.prepare<[string], { slug: string; status: string }>(
    'SELECT slug, status FROM projects WHERE id = ?',
  );

  function slugOf(projectId: string): string {
    const row = find.get(projectId);
    if (!row || row.status === 'archived') throw new FilesError('project_not_found');
    if (row.status !== 'ready') throw new FilesError('project_not_ready');
    return row.slug;
  }

  async function typeOf(slug: string, folder: string, entry: Dirent): Promise<FileEntry['type']> {
    if (entry.isDirectory()) return 'dir';
    if (entry.isFile()) return 'file';
    if (!entry.isSymbolicLink()) return 'blocked';
    try {
      const real = await paths.realPathInProject(slug, join(folder, entry.name));
      const info = await stat(real);
      return info.isDirectory() ? 'dir' : info.isFile() ? 'file' : 'blocked';
    } catch {
      // A broken link, or one that leaves the project.
      return 'blocked';
    }
  }

  return {
    async list(projectId, requested) {
      const slug = slugOf(projectId);
      const path = normalize(requested);
      try {
        const dir = await paths.realPathInProject(slug, path);
        const found = (await readdir(dir, { withFileTypes: true })).filter(
          (entry) => entry.name.toLowerCase() !== '.git',
        );
        const kept = found
          .sort(
            (a, b) =>
              Number(b.isDirectory()) - Number(a.isDirectory()) || order.compare(a.name, b.name),
          )
          .slice(0, FOLDER_ENTRY_LIMIT);
        const entries = await Promise.all(
          kept.map(async (entry) => ({ name: entry.name, type: await typeOf(slug, path, entry) })),
        );
        // A link to a folder goes with the folders.
        entries.sort((a, b) => Number(b.type === 'dir') - Number(a.type === 'dir'));
        return { path, entries, truncated: found.length > kept.length };
      } catch (error) {
        if (errnoOf(error) === 'ENOTDIR') throw new FilesError('not_a_folder');
        throw translate(error);
      }
    },

    async download(projectId, requested) {
      const slug = slugOf(projectId);
      const path = normalize(requested);
      try {
        const file = await paths.openInProject(slug, path);
        try {
          const info = await file.stat();
          if (!info.isFile()) throw new FilesError('not_a_file');
          const { size } = info;
          if (size === 0) {
            await file.close();
            return { name: basename(path), size, stream: Readable.from([]) };
          }
          // Bounded to the size that was announced, even if the file grows meanwhile; the
          // stream owns the file from here and closes it when it ends or is destroyed.
          return {
            name: basename(path),
            size,
            stream: file.createReadStream({ start: 0, end: size - 1, autoClose: true }),
          };
        } catch (error) {
          await file.close().catch(() => undefined);
          throw error;
        }
      } catch (error) {
        if (errnoOf(error) === 'ENOTDIR') throw new FilesError('file_not_found');
        throw translate(error);
      }
    },

    async read(projectId, requested) {
      const slug = slugOf(projectId);
      const path = normalize(requested);
      try {
        const file = await paths.openInProject(slug, path);
        try {
          const info = await file.stat();
          if (!info.isFile()) throw new FilesError('not_a_file');
          const { size } = info;
          const mediaType = IMAGES[extname(path).toLowerCase()];
          if (mediaType && size > FILE_IMAGE_LIMIT) {
            return { kind: 'binary', path, size, reason: 'too_large' };
          }
          // Bounded even if the file grows while it is read.
          const buffer = Buffer.alloc(
            Math.min(size, mediaType ? FILE_IMAGE_LIMIT : FILE_TEXT_LIMIT),
          );
          let length = 0;
          while (length < buffer.length) {
            const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
            if (bytesRead === 0) break;
            length += bytesRead;
          }
          const bytes = buffer.subarray(0, length);
          if (mediaType) {
            return { kind: 'image', path, size, mediaType, data: bytes.toString('base64') };
          }
          if (bytes.subarray(0, SNIFF_BYTES).includes(0)) {
            return { kind: 'binary', path, size, reason: 'binary' };
          }
          const truncated = size > length;
          // In stream mode a character cut in half at the limit is dropped, not garbled.
          const text = new TextDecoder().decode(bytes, { stream: truncated });
          return { kind: 'text', path, size, text, truncated };
        } finally {
          await file.close();
        }
      } catch (error) {
        if (errnoOf(error) === 'ENOTDIR') throw new FilesError('file_not_found');
        throw translate(error);
      }
    },
  };
}
