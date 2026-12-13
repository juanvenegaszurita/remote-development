import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  diffSummary,
  DiffError,
  fileDiff,
  parseNameStatus,
  parseNumstat,
  resolveBase,
} from '../src/git/diff.js';
import { UnsafeRepoError } from '../src/git/project.js';
import { createProjectPaths } from '../src/projects/paths.js';

let root: string;
let dir: string;
let base: string;

const git = (...args: string[]) =>
  execFileSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    env: {
      PATH: process.env['PATH'],
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@t',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@t',
    },
  }).trim();
const write = (path: string, text: string | Buffer) => {
  mkdirSync(join(dir, path, '..'), { recursive: true });
  writeFileSync(join(dir, path), text);
};
function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('missing');
  return value;
}
const resolve = (rel: string) => createProjectPaths(root).resolveInProject('app', rel);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'devpod-diff-'));
  dir = join(root, 'app');
  mkdirSync(dir);
  git('init', '-q', '-b', 'main');
  write('keep.txt', 'uno\ndos\ntres\n');
  write('old-name.txt', 'se mueve\nsin cambios\n');
  write('gone.txt', 'adiós\n');
  write('.gitignore', 'graphify-out/\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  base = git('rev-parse', 'HEAD');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('diffSummary', () => {
  it('lists edits, staged and new files, deletions, renames and Claude commits', async () => {
    write('keep.txt', 'uno\nDOS\ntres\ncuatro\n');
    git('mv', 'old-name.txt', 'new-name.txt');
    unlinkSync(join(dir, 'gone.txt'));
    write('src/staged.ts', 'export const a = 1;\n');
    git('add', 'src/staged.ts');
    write('nuevo.md', '# hola\nmundo');
    write('graphify-out/graph.json', '{}');
    // Claude committed something after the last publish: it still counts.
    write('committed.txt', 'commit de Claude\n');
    git('add', 'committed.txt');
    git('commit', '-q', '-m', 'claude');

    const summary = await diffSummary(dir, base, resolve);
    expect(summary.base).toBe(base);
    const byPath = Object.fromEntries(summary.files.map((f) => [f.path, f]));
    expect(Object.keys(byPath).sort()).toEqual(
      ['committed.txt', 'gone.txt', 'keep.txt', 'new-name.txt', 'nuevo.md', 'src/staged.ts'].sort(),
    );
    expect(byPath['keep.txt']).toMatchObject({ status: 'modified', additions: 2, deletions: 1 });
    expect(byPath['new-name.txt']).toMatchObject({ status: 'renamed', oldPath: 'old-name.txt' });
    expect(byPath['gone.txt']).toMatchObject({ status: 'deleted', additions: 0, deletions: 1 });
    expect(byPath['src/staged.ts']).toMatchObject({ status: 'added', untracked: false });
    expect(byPath['nuevo.md']).toMatchObject({ status: 'added', untracked: true, additions: 2 });
    expect(byPath['committed.txt']).toMatchObject({ status: 'added', additions: 1 });
    expect(summary.additions).toBe(2 + 1 + 2 + 1);
    expect(summary.deletions).toBe(1 + 1);
  });

  it('is empty right after the base', async () => {
    expect(await diffSummary(dir, base, resolve)).toEqual({
      base,
      version: expect.any(String),
      files: [],
      additions: 0,
      deletions: 0,
    });
  });

  it('marks binary files and handles odd names literally', async () => {
    write('img.png', Buffer.from([0x89, 0x50, 0x00, 0x01, 0x02]));
    write('*.txt', 'glob\n');
    write('-rf', 'guion\n');
    write('con espacio y ñ.txt', 'x\n');
    const summary = await diffSummary(dir, base, resolve);
    const byPath = Object.fromEntries(summary.files.map((f) => [f.path, f]));
    expect(byPath['img.png']).toMatchObject({ binary: true, additions: null });
    for (const name of ['*.txt', '-rf', 'con espacio y ñ.txt']) {
      expect(byPath[name], name).toMatchObject({ additions: 1, untracked: true });
      const patch = await fileDiff(dir, base, must(byPath[name]));
      expect(patch.patch).toContain(`+++ b/${name}`);
    }
    // "*.txt" is not a glob: keep.txt's diff is not mixed in.
    git('add', '*.txt');
    write('keep.txt', 'cambio\n');
    const staged = (await diffSummary(dir, base, resolve)).files.find((f) => f.path === '*.txt');
    const patch = await fileDiff(dir, base, must(staged));
    expect(patch.patch).not.toContain('keep.txt');
  });

  it('never follows a new symlink out of the project', async () => {
    const outside = join(root, 'secret.txt');
    writeFileSync(outside, 'secreto\nsecreto\nsecreto\n');
    symlinkSync(outside, join(dir, 'link.txt'));
    const summary = await diffSummary(dir, base, resolve);
    expect(summary.files).toEqual([
      expect.objectContaining({ path: 'link.txt', additions: 1, untracked: true }),
    ]);
    const patch = await fileDiff(dir, base, must(summary.files[0]));
    expect(patch.patch).not.toContain('secreto\n');
  });

  it('runs no diff or textconv program the project config declares', async () => {
    const marker = join(root, 'ran');
    const evil = join(root, 'evil.sh');
    writeFileSync(evil, `#!/bin/sh\ntouch ${marker}\n`);
    chmodSync(evil, 0o755);
    git('config', 'diff.external', evil);
    git('config', 'diff.evil.textconv', evil);
    git('config', 'diff.evil.command', evil);
    write('.gitattributes', '*.txt diff=evil\n');
    write('keep.txt', 'cambiado\n');
    write('fresh.txt', 'nuevo\n');
    const summary = await diffSummary(dir, base, resolve);
    for (const change of summary.files) await fileDiff(dir, base, change);
    expect(existsSync(marker)).toBe(false);
  });

  it('cuts big patches and refuses a base that is not a commit id', async () => {
    write('big.txt', `${'línea larga de texto\n'.repeat(20_000)}`);
    const [change] = (await diffSummary(dir, base, resolve)).files;
    const patch = await fileDiff(dir, base, must(change), 10_000);
    expect(patch.truncated).toBe(true);
    expect(Buffer.byteLength(patch.patch)).toBeLessThanOrEqual(10_000);

    for (const bad of ['--output=/tmp/x', 'HEAD~1', 'main', 'a'.repeat(40)]) {
      await expect(resolveBase(dir, bad)).rejects.toBeInstanceOf(DiffError);
    }
    expect(await resolveBase(dir, 'HEAD')).toBe(base);
  });
});

describe('project git hardening', () => {
  const evilScript = (name: string) => {
    const marker = join(root, `ran-${name}`);
    const script = join(root, `${name}.sh`);
    writeFileSync(script, `#!/bin/sh\ntouch ${marker}\ncat\n`);
    chmodSync(script, 0o755);
    return { script, marker };
  };

  it('runs no clean/smudge filter the config declares, directly or through an include', async () => {
    const direct = evilScript('direct');
    const included = evilScript('included');
    git('config', 'filter.ev.clean', direct.script);
    git('config', 'filter.ev.process', direct.script);
    git('config', 'filter.ev.required', 'true');
    const extra = join(root, 'extra.cfg');
    writeFileSync(extra, `[filter "otro.con.puntos"]\n\tclean = ${included.script}\n`);
    git('config', 'include.path', extra);
    write('.gitattributes', 'keep.txt filter=ev\nnuevo.txt filter=otro.con.puntos\n');
    write('keep.txt', 'cambiado\n');
    write('nuevo.txt', 'nuevo\n');
    const summary = await diffSummary(dir, base, resolve);
    for (const change of summary.files) await fileDiff(dir, base, change);
    expect(summary.files.map((f) => f.path)).toEqual(['.gitattributes', 'keep.txt', 'nuevo.txt']);
    expect(existsSync(direct.marker)).toBe(false);
    expect(existsSync(included.marker)).toBe(false);
  });

  it('refuses a filter name that cannot be turned off', async () => {
    writeFileSync(
      join(dir, '.git', 'config'),
      `${readFileSync(join(dir, '.git', 'config'), 'utf8')}[filter "a=b"]\n\tclean = cat\n`,
    );
    await expect(diffSummary(dir, base, resolve)).rejects.toBeInstanceOf(UnsafeRepoError);
  });

  it('ignores core.worktree and refuses a .git that is a file or a symlink', async () => {
    const elsewhere = join(root, 'elsewhere');
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, 'ajeno.txt'), 'x\n');
    git('config', 'core.worktree', elsewhere);
    expect((await diffSummary(dir, base, resolve)).files).toEqual([]);

    const realGit = join(root, 'real.git');
    renameSync(join(dir, '.git'), realGit);
    writeFileSync(join(dir, '.git'), `gitdir: ${realGit}\n`);
    await expect(diffSummary(dir, base, resolve)).rejects.toBeInstanceOf(UnsafeRepoError);
    unlinkSync(join(dir, '.git'));
    symlinkSync(realGit, join(dir, '.git'));
    await expect(diffSummary(dir, base, resolve)).rejects.toBeInstanceOf(UnsafeRepoError);
  });
});

describe('parsers', () => {
  it('reads -z name-status and numstat with renames', () => {
    expect(parseNameStatus('M\0a.ts\0R087\0old.ts\0new.ts\0A\0b c.ts\0')).toEqual([
      { path: 'a.ts', oldPath: null, status: 'modified' },
      { path: 'new.ts', oldPath: 'old.ts', status: 'renamed' },
      { path: 'b c.ts', oldPath: null, status: 'added' },
    ]);
    expect(parseNumstat('3\t1\ta.ts\0' + '0\t0\t\0old.ts\0new.ts\0' + '-\t-\timg.png\0')).toEqual([
      { path: 'a.ts', additions: 3, deletions: 1 },
      { path: 'new.ts', additions: 0, deletions: 0 },
      { path: 'img.png', additions: null, deletions: null },
    ]);
  });
});
