import { constants, type Dirent } from 'node:fs';
import { open, readdir, readFile, rename, stat, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { basename, dirname, extname, join } from 'node:path';
import type { Database } from 'better-sqlite3';
import {
  FILE_EDIT_LIMIT,
  FILE_IMAGE_LIMIT,
  FILE_TEXT_LIMIT,
  FOLDER_ENTRY_LIMIT,
  type FileContent,
  type FileEntry,
  type FolderListing,
  type ImageMediaType,
  type WriteFileInput,
  type WriteFileResult,
} from '@devpod/shared';
import type { TurnQueue } from '../agent/queue.js';
import type { ProjectPaths } from './paths.js';

export type FilesErrorCode =
  | 'project_not_found'
  | 'project_not_ready'
  | 'file_not_found'
  | 'not_a_folder'
  | 'not_a_file'
  // Saving (F26)
  | 'project_busy'
  | 'file_changed'
  | 'too_large'
  | 'not_editable'
  | 'invalid_content';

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

/**
 * The project's files for the explorer (F14): it lists and reads, and since F26 it also saves
 * the text of a file that already exists. It never creates, renames or deletes, and never runs git.
 */
export interface ProjectFiles {
  /**
   * Replaces the text of an existing text file (F26). Same path checks as `read`; refused while
   * a turn runs in the project, and if the file changed since `input.version` (unless `force`).
   * Atomic, and keeps the file's permissions and its UTF-8 BOM.
   */
  write(projectId: string, path: string, input: WriteFileInput): Promise<WriteFileResult>;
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

/** Identifies one state of a file: if its size or time change, so does this. */
const versionOf = (info: { size: number; mtimeMs: number }): string =>
  `${info.size}-${info.mtimeMs}`;

const strictDecoder = new TextDecoder('utf-8', { fatal: true });
function isUtf8(bytes: Uint8Array): boolean {
  try {
    strictDecoder.decode(bytes);
    return true;
  } catch {
    return false;
  }
}

const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

export function createProjectFiles(deps: {
  db: Database;
  paths: ProjectPaths;
  /** With it, a save waits for the project's slot and never runs during a turn (F26). */
  queue?: TurnQueue;
  /** Called after a file was saved, to refresh the changes of the project. */
  onWritten?: (projectId: string) => void;
}): ProjectFiles {
  const { paths, queue } = deps;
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

  /** The save itself, already inside the project's slot. */
  async function save(slug: string, path: string, input: WriteFileInput): Promise<WriteFileResult> {
    const body = Buffer.from(input.text, 'utf8');
    if (body.length > FILE_EDIT_LIMIT) throw new FilesError('too_large');
    if (input.text.includes('\0')) throw new FilesError('invalid_content');
    let real: string;
    try {
      real = await paths.realPathInProject(slug, path);
    } catch (error) {
      throw translate(error);
    }
    const current = await stat(real).catch((error: unknown) => {
      throw translate(error);
    });
    if (!current.isFile()) throw new FilesError('not_a_file');
    if (current.size > FILE_EDIT_LIMIT) throw new FilesError('not_editable');

    // What is there now must be text this editor can write back without losing anything.
    const before = await readFile(real).catch((error: unknown) => {
      throw translate(error);
    });
    if (before.length > FILE_EDIT_LIMIT || before.includes(0) || !isUtf8(before)) {
      throw new FilesError('not_editable');
    }
    if (!input.force && versionOf(current) !== input.version) {
      throw new FilesError('file_changed');
    }
    const bom = before.subarray(0, 3).equals(UTF8_BOM);

    // Written next to the file and renamed over it: nobody ever sees half a file.
    const temp = join(dirname(real), `.${basename(real)}.devpod-${randomUUID()}.tmp`);
    try {
      const out = await open(
        temp,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      );
      try {
        await out.chmod(current.mode & 0o7777);
        if (bom) await out.write(UTF8_BOM);
        await out.write(body);
        await out.sync();
      } finally {
        await out.close();
      }
      // Once more right before replacing it, in case it changed while the temp file was written.
      const last = await stat(real);
      if (!input.force && versionOf(last) !== input.version) {
        throw new FilesError('file_changed');
      }
      await rename(temp, real);
    } catch (error) {
      await unlink(temp).catch(() => undefined);
      throw translate(error);
    }
    const saved = await stat(real);
    return { path, size: saved.size, version: versionOf(saved) };
  }

  return {
    async write(projectId, requested, input) {
      const slug = slugOf(projectId);
      const path = normalize(requested);
      if (queue && (queue.isBusy(projectId) || queue.waiting(projectId).length > 0)) {
        throw new FilesError('project_busy');
      }
      const result = await (queue
        ? queue.enqueue(projectId, () => save(slug, path, input)).promise
        : save(slug, path, input));
      deps.onWritten?.(projectId);
      return result;
    },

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
          const editable = !truncated && isUtf8(bytes);
          return { kind: 'text', path, size, text, truncated, editable, version: versionOf(info) };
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
