import { constants, type Dirent } from 'node:fs';
import { lstat, mkdir, open, readdir, readFile, rename, rm, stat, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { basename, dirname, extname, join } from 'node:path';
import type { Database } from 'better-sqlite3';
import {
  FILE_EDIT_LIMIT,
  FILE_IMAGE_LIMIT,
  FILE_TEXT_LIMIT,
  FOLDER_ENTRY_LIMIT,
  RESERVED_REPO_FOLDERS,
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
  | 'invalid_content'
  // Creating, renaming and deleting (F28)
  | 'already_exists'
  | 'protected'
  | 'invalid_name'
  | 'invalid_move';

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
  /**
   * Creates an empty file or a folder (F28), with the folders it needs on the way. It never
   * replaces something that exists. Same slot and path rules as `write`.
   */
  create(projectId: string, path: string, type: 'file' | 'dir'): Promise<string>;
  /**
   * Renames or moves a file or folder inside the project (F28). The destination must not exist.
   * The folders of the repos, `specs` and `graphify-out` stay where they are.
   */
  rename(projectId: string, from: string, to: string): Promise<string>;
  /**
   * Deletes a file, a link (not what it points at) or a folder with everything in it (F28).
   * Same protected folders as `rename`.
   */
  remove(projectId: string, path: string): Promise<void>;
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

  /** Folders of the project that the system depends on: nobody renames or deletes them here. */
  const principalOf = deps.db.prepare<[string], { principal_folder: string | null }>(
    'SELECT principal_folder FROM projects WHERE id = ?',
  );
  const reposOf = deps.db.prepare<[string], { slug: string }>(
    "SELECT slug FROM project_repos WHERE project_id = ? AND status != 'removed'",
  );
  function protectedFolders(projectId: string): Set<string> {
    const folders = new Set<string>(RESERVED_REPO_FOLDERS);
    const principal = principalOf.get(projectId)?.principal_folder;
    if (principal) folders.add(principal);
    for (const { slug } of reposOf.all(projectId)) folders.add(slug);
    return folders;
  }

  /** Runs a change in the project's queue slot, never during a turn, and tells the changes. */
  async function inSlot<T>(projectId: string, job: () => Promise<T>): Promise<T> {
    if (queue && (queue.isBusy(projectId) || queue.waiting(projectId).length > 0)) {
      throw new FilesError('project_busy');
    }
    const result = await (queue ? queue.enqueue(projectId, job).promise : job());
    deps.onWritten?.(projectId);
    return result;
  }

  /** A path of something to create, rename to or delete: inside the project, without `.git`. */
  function entryPath(requested: string): string {
    const path = normalize(requested);
    if (path === '' || path.startsWith('/')) throw new FilesError('invalid_name');
    for (const segment of path.split('/')) {
      // eslint-disable-next-line no-control-regex
      if (segment.length > 255 || /[\u0000-\u001f\u007f\\]/.test(segment)) {
        throw new FilesError('invalid_name');
      }
      if (segment === '..' || segment.toLowerCase() === '.git')
        throw new FilesError('invalid_name');
    }
    return path;
  }

  /**
   * The real folder where `path` goes, and the names still missing under it. The closest folder
   * that exists is checked like a read (inside the project, never `.git`, through links too).
   */
  async function placeOf(slug: string, path: string): Promise<{ real: string; missing: string[] }> {
    const parts = path.split('/');
    const missing: string[] = [];
    for (;;) {
      const here = parts.join('/');
      try {
        const real = await paths.realPathInProject(slug, here);
        if (!(await stat(real)).isDirectory()) {
          // The whole path is already a file; a file in the middle of it is not a folder.
          throw new FilesError(missing.length === 0 ? 'already_exists' : 'not_a_folder');
        }
        return { real, missing: missing.reverse() };
      } catch (error) {
        if (errnoOf(error) === 'ENOTDIR') throw new FilesError('not_a_folder');
        if (errnoOf(error) !== 'ENOENT' || parts.length === 0) throw translate(error);
        missing.push(parts.pop() as string);
      }
    }
  }

  /** An existing entry itself (a link is the link, not its target), and where it lives. */
  async function entryOf(slug: string, path: string) {
    try {
      const parent = await paths.realPathInProject(
        slug,
        dirname(path) === '.' ? '' : dirname(path),
      );
      const real = join(parent, basename(path));
      return { real, info: await lstat(real) };
    } catch (error) {
      if (errnoOf(error) === 'ENOTDIR') throw new FilesError('file_not_found');
      throw translate(error);
    }
  }

  const exists = (real: string) =>
    lstat(real).then(
      () => true,
      () => false,
    );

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
      return inSlot(projectId, () => save(slug, path, input));
    },

    async create(projectId, requested, type) {
      const slug = slugOf(projectId);
      const path = entryPath(requested);
      if (protectedFolders(projectId).has(path)) throw new FilesError('protected');
      return inSlot(projectId, async () => {
        const { real, missing } = await placeOf(slug, path);
        const target = join(real, ...missing);
        try {
          await mkdir(dirname(target), { recursive: true });
          if (type === 'dir') {
            await mkdir(target);
          } else {
            const created = await open(
              target,
              constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
              0o644,
            );
            await created.close();
          }
        } catch (error) {
          if (errnoOf(error) === 'EEXIST') throw new FilesError('already_exists');
          if (errnoOf(error) === 'ENOTDIR') throw new FilesError('not_a_folder');
          throw error;
        }
        return path;
      });
    },

    async rename(projectId, fromRequested, toRequested) {
      const slug = slugOf(projectId);
      const from = entryPath(fromRequested);
      const to = entryPath(toRequested);
      const keep = protectedFolders(projectId);
      if (keep.has(from) || keep.has(to)) throw new FilesError('protected');
      if (to === from || to.startsWith(`${from}/`)) throw new FilesError('invalid_move');
      return inSlot(projectId, async () => {
        const source = await entryOf(slug, from);
        const { real, missing } = await placeOf(slug, to);
        // The destination folder has to exist: moving does not create folders.
        if (missing.length > 1) throw new FilesError('file_not_found');
        const target = join(real, ...missing);
        if (missing.length === 0 || (await exists(target))) throw new FilesError('already_exists');
        // A folder cannot go inside itself, also through the real location.
        if (target === source.real || target.startsWith(`${source.real}/`)) {
          throw new FilesError('invalid_move');
        }
        await rename(source.real, target);
        return to;
      });
    },

    async remove(projectId, requested) {
      const slug = slugOf(projectId);
      const path = entryPath(requested);
      if (protectedFolders(projectId).has(path)) throw new FilesError('protected');
      await inSlot(projectId, async () => {
        const { real, info } = await entryOf(slug, path);
        // A link goes by itself: what it points at stays.
        if (info.isDirectory()) await rm(real, { recursive: true });
        else await unlink(real);
      });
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
