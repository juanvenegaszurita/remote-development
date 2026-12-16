import { constants } from 'node:fs';
import { open, readlink, realpath, type FileHandle } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

export const DEFAULT_PROJECTS_ROOT = '/workspace/projects';

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const MAX_RELATIVE_PATH = 4096;

export type PathErrorCode =
  | 'invalid_slug'
  | 'invalid_path'
  | 'absolute_path'
  | 'parent_segment'
  | 'outside_project'
  | 'git_folder';

export class PathError extends Error {
  override name = 'PathError';
  constructor(
    readonly code: PathErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** Lowercase letters, digits and inner hyphens; 1 to 63 characters. */
export function validateSlug(slug: string): string {
  if (!SLUG_RE.test(slug)) {
    throw new PathError(
      'invalid_slug',
      'slug must be 1-63 lowercase letters, digits or inner hyphens',
    );
  }
  return slug;
}

/** Builds a slug from a project name ("Mi Proyecto Ñandú" -> "mi-proyecto-nandu"). */
export function slugify(name: string): string {
  const slug = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
    .replace(/-+$/g, '');
  return validateSlug(slug);
}

export interface ProjectPaths {
  readonly root: string;
  /** Absolute folder of a project. Does not touch the filesystem. */
  projectDir(slug: string): string;
  /**
   * Resolves a path relative to the project folder and guarantees that the real
   * location (after following symlinks) stays inside it. Works for files that do not
   * exist yet by checking their closest existing ancestor.
   */
  resolveInProject(slug: string, relativePath: string): Promise<string>;
  /**
   * The real location (no symlinks left) of something that exists in the project, to read
   * it. Rejects what is inside a `.git` folder, also through a symlink.
   */
  realPathInProject(slug: string, relativePath: string): Promise<string>;
  /**
   * Opens a file of the project to read it. Claude may be changing the folder meanwhile, so
   * what was opened is checked again: a symlink swapped in between does not get through.
   */
  openInProject(slug: string, relativePath: string): Promise<FileHandle>;
  /**
   * Where the repos removed from a project go: <root>/.trash/<slug>. Outside every project
   * folder, so Claude's sandbox (which opens only the project folder) no longer sees them.
   * `.trash` is never a valid slug.
   */
  trashDir(slug: string): string;
}

/** The only place that turns user or git supplied paths into filesystem paths. */
export function createProjectPaths(root: string = DEFAULT_PROJECTS_ROOT): ProjectPaths {
  const absoluteRoot = resolve(root);

  function projectDir(slug: string): string {
    return join(absoluteRoot, validateSlug(slug));
  }

  async function resolveInProject(slug: string, relativePath: string): Promise<string> {
    const dir = projectDir(slug);
    checkRelativePath(relativePath);
    const target = resolve(dir, relativePath);
    if (!isInside(dir, target)) {
      throw new PathError('outside_project', 'path leaves the project folder');
    }

    // The project folder itself must be a real folder under the real root.
    const realRoot = await realpath(absoluteRoot);
    const realDir = await realpathOrNull(dir);
    if (realDir === null || realDir !== join(realRoot, slug)) {
      throw new PathError('outside_project', 'project folder is missing or is a symlink');
    }

    const realTarget = await realpathOfClosestExisting(target);
    if (!isInside(realDir, realTarget)) {
      throw new PathError('outside_project', 'path leaves the project folder through a symlink');
    }
    return target;
  }

  async function readable(slug: string, real: string): Promise<string> {
    const realDir = join(await realpath(absoluteRoot), slug);
    if (!isInside(realDir, real)) {
      throw new PathError('outside_project', 'path leaves the project folder through a symlink');
    }
    const segments = relative(realDir, real).split(sep);
    if (segments.some((segment) => segment.toLowerCase() === '.git')) {
      throw new PathError('git_folder', 'the .git folder is not readable');
    }
    return real;
  }

  async function realPathInProject(slug: string, relativePath: string): Promise<string> {
    return readable(slug, await realpath(await resolveInProject(slug, relativePath)));
  }

  async function openInProject(slug: string, relativePath: string): Promise<FileHandle> {
    const real = await realPathInProject(slug, relativePath);
    // O_NONBLOCK: opening a named pipe must not wait for a writer.
    const file = await open(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (process.platform === 'linux')
        await readable(slug, await readlink(`/proc/self/fd/${file.fd}`));
      return file;
    } catch (error) {
      await file.close();
      throw error;
    }
  }

  return {
    root: absoluteRoot,
    projectDir,
    resolveInProject,
    realPathInProject,
    openInProject,
    trashDir: (slug) => join(absoluteRoot, '.trash', validateSlug(slug)),
  };
}

function checkRelativePath(relativePath: string): void {
  if (relativePath.length > MAX_RELATIVE_PATH || relativePath.includes('\0')) {
    throw new PathError('invalid_path', 'invalid path');
  }
  if (isAbsolute(relativePath)) {
    throw new PathError('absolute_path', 'absolute paths are not allowed');
  }
  if (relativePath.split(/[\\/]/).includes('..')) {
    throw new PathError('parent_segment', 'paths with ".." are not allowed');
  }
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

async function realpathOrNull(path: string): Promise<string | null> {
  try {
    return await realpath(path);
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

/** realpath of `path`, or of its closest existing ancestor plus the missing tail. */
async function realpathOfClosestExisting(path: string): Promise<string> {
  const missing: string[] = [];
  let current = path;
  for (;;) {
    const real = await realpathOrNull(current);
    if (real !== null) return join(real, ...missing.reverse());
    const parent = resolve(current, '..');
    if (parent === current) return path;
    missing.push(relative(parent, current));
    current = parent;
  }
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  );
}
