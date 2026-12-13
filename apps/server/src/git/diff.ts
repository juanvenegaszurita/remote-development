import { createHash } from 'node:crypto';
import { lstat, open } from 'node:fs/promises';
import { posix } from 'node:path';
import type { DiffSummary, FileChange, FileChangeStatus, FileDiff } from '@devpod/shared';
import { openProjectGit, type ProjectGit } from './project.js';

/**
 * Every diff the server runs: the project's .git/config could declare external diff or
 * textconv programs (Claude can write it), so neither runs. Paths are literal, never globs.
 */
const DIFF_FLAGS = ['--no-ext-diff', '--no-textconv', '--no-color'] as const;
/** Paths are literal (never globs) and patch headers keep UTF-8 names unescaped. */
const LITERAL = ['-c', 'core.quotePath=false', '--literal-pathspecs'] as const;

/** Max bytes of one file's patch sent to the PWA. */
export const PATCH_LIMIT_BYTES = 512 * 1024;
/** Untracked files larger than this are not read to count their lines. */
const COUNT_LIMIT_BYTES = 8 * 1024 * 1024;

const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/** Resolves a project-relative path through ProjectPaths.resolveInProject. */
export type ResolveInProject = (relativePath: string) => Promise<string>;

export class DiffError extends Error {
  override name = 'DiffError';
}

/** The base as a full commit id; it must be a commit that still exists. */
export async function resolveBase(dir: string, base: string): Promise<string> {
  return baseOf(await openProjectGit(dir), base);
}

async function baseOf(git: ProjectGit, base: string): Promise<string> {
  const candidate = base.trim().toLowerCase();
  // A sha or HEAD only: nothing that git could read as an option or a revision range.
  if (!SHA.test(candidate) && candidate !== 'head') throw new DiffError('invalid base');
  let sha: string;
  try {
    const ref = `${candidate === 'head' ? 'HEAD' : candidate}^{commit}`;
    sha = (await git.run(['rev-parse', '--verify', '-q', ref])).trim();
  } catch {
    throw new DiffError('the base commit no longer exists');
  }
  if (!SHA.test(sha)) throw new DiffError('base is not a commit');
  return sha;
}

const STATUS: Record<string, FileChangeStatus> = {
  A: 'added',
  M: 'modified',
  D: 'deleted',
  R: 'renamed',
  C: 'added',
  T: 'typechange',
};

interface NameStatus {
  path: string;
  oldPath: string | null;
  status: FileChangeStatus;
}

export function parseNameStatus(output: string): NameStatus[] {
  const tokens = output.split('\0');
  const entries: NameStatus[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const code = tokens[i];
    if (code === undefined || code === '') continue;
    const letter = code[0] ?? '';
    if (letter === 'R' || letter === 'C') {
      const oldPath = tokens[++i];
      const path = tokens[++i];
      if (oldPath === undefined || path === undefined) break;
      entries.push({
        path,
        oldPath: letter === 'R' ? oldPath : null,
        status: STATUS[letter] ?? 'modified',
      });
    } else {
      const path = tokens[++i];
      if (path === undefined) break;
      entries.push({ path, oldPath: null, status: STATUS[letter] ?? 'modified' });
    }
  }
  return entries;
}

interface NumStat {
  path: string;
  additions: number | null;
  deletions: number | null;
}

export function parseNumstat(output: string): NumStat[] {
  const tokens = output.split('\0');
  const entries: NumStat[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === undefined || token === '') continue;
    const [add, del, inlinePath] = token.split('\t');
    let path = inlinePath;
    if (path === '') {
      // Rename: "a\td\t" then old path, then new path.
      i++;
      path = tokens[++i];
    }
    if (path === undefined || add === undefined || del === undefined) break;
    entries.push({
      path,
      additions: add === '-' ? null : Number(add),
      deletions: del === '-' ? null : Number(del),
    });
  }
  return entries;
}

/** Lines and binary-ness of a new file, read without following a symlink out. */
async function untrackedStats(
  resolve: ResolveInProject,
  path: string,
): Promise<{ additions: number | null; binary: boolean }> {
  // The folder goes through resolveInProject; the file itself is never followed if a link.
  const folder = await resolve(posix.dirname(path) === '.' ? '.' : posix.dirname(path));
  const full = `${folder}/${posix.basename(path)}`;
  const info = await lstat(full);
  if (info.isSymbolicLink()) return { additions: 1, binary: false };
  if (!info.isFile()) return { additions: null, binary: true };
  if (info.size > COUNT_LIMIT_BYTES) return { additions: null, binary: false };
  const handle = await open(full, 'r');
  try {
    const data = await handle.readFile();
    if (data.subarray(0, 8000).includes(0)) return { additions: null, binary: true };
    if (data.length === 0) return { additions: 0, binary: false };
    let lines = 0;
    for (const byte of data) if (byte === 0x0a) lines++;
    if (data[data.length - 1] !== 0x0a) lines++;
    return { additions: lines, binary: false };
  } finally {
    await handle.close();
  }
}

/**
 * What changed in the folder since `base` (the last published commit): Claude's commits,
 * staged and unstaged edits, and new files. Ignored files (graphify-out/) are left out.
 */
export async function diffSummary(
  dir: string,
  base: string,
  resolve: ResolveInProject,
): Promise<DiffSummary> {
  const project = await openProjectGit(dir);
  const sha = await baseOf(project, base);
  const git = (args: string[]) => project.run([...LITERAL, ...args]);
  const [names, numstat, others] = await Promise.all([
    git(['diff', ...DIFF_FLAGS, '-M', '--name-status', '-z', sha, '--']),
    git(['diff', ...DIFF_FLAGS, '-M', '--numstat', '-z', sha, '--']),
    git(['ls-files', '--others', '--exclude-standard', '-z']),
  ]);
  const counts = new Map(parseNumstat(numstat).map((entry) => [entry.path, entry]));
  const files: FileChange[] = parseNameStatus(names).map((entry) => {
    const count = counts.get(entry.path);
    const binary = count !== undefined && count.additions === null;
    return {
      ...entry,
      additions: count?.additions ?? (binary ? null : 0),
      deletions: count?.deletions ?? (binary ? null : 0),
      binary,
      untracked: false,
    };
  });
  for (const path of others.split('\0')) {
    // A nested repository is listed as "folder/": it is not a file of this project.
    if (path === '' || path.endsWith('/')) continue;
    const stats = await untrackedStats(resolve, path).catch(() => ({
      additions: null,
      binary: true,
    }));
    files.push({
      path,
      oldPath: null,
      status: 'added',
      additions: stats.additions,
      deletions: stats.binary ? null : 0,
      binary: stats.binary,
      untracked: true,
    });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  // Size and mtime of every file still there: an edit that keeps the line counts still
  // changes the version.
  const stamps = await Promise.all(
    files
      .filter((f) => f.status !== 'deleted')
      .map(async (f) => {
        const folder = await resolve(posix.dirname(f.path)).catch(() => null);
        const info =
          folder && (await lstat(`${folder}/${posix.basename(f.path)}`).catch(() => null));
        return info ? [f.path, info.size, info.mtimeMs] : [f.path];
      }),
  );
  const version = createHash('sha256')
    .update(JSON.stringify({ base: sha, files, stamps }))
    .digest('hex')
    .slice(0, 32);
  return {
    base: sha,
    version,
    files,
    additions: files.reduce((sum, f) => sum + (f.additions ?? 0), 0),
    deletions: files.reduce((sum, f) => sum + (f.deletions ?? 0), 0),
  };
}

/** The patch of one changed file, cut at PATCH_LIMIT_BYTES. */
export async function fileDiff(
  dir: string,
  base: string,
  change: FileChange,
  limitBytes = PATCH_LIMIT_BYTES,
): Promise<FileDiff> {
  if (change.binary) return { path: change.path, patch: '', binary: true, truncated: false };
  const project = await openProjectGit(dir);
  const sha = await baseOf(project, base);
  const { stdout, truncated } = change.untracked
    ? await project.capped(
        [...LITERAL, 'diff', ...DIFF_FLAGS, '--no-index', '--', '/dev/null', change.path],
        { limitBytes, okExitCodes: [1] },
      )
    : await project.capped(
        [
          ...LITERAL,
          'diff',
          ...DIFF_FLAGS,
          '-M',
          sha,
          '--',
          ...(change.oldPath === null ? [] : [change.oldPath]),
          change.path,
        ],
        { limitBytes },
      );
  return { path: change.path, patch: stdout, binary: false, truncated };
}

/**
 * Puts the folder back to `base`: Claude's commits, edits and new files go away; ignored
 * files (graphify-out/, node_modules/) stay. The caller checks the version first.
 */
export async function discardChanges(dir: string, base: string): Promise<void> {
  const project = await openProjectGit(dir);
  const sha = await baseOf(project, base);
  await project.run(['reset', '-q', '--hard', sha]);
  await project.run(['clean', '-q', '-f', '-d']);
}
