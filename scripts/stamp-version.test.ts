import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { commitOf, stampVersions } from './stamp-version.mjs';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'devpod-stamp-'));
  for (const [dir, version] of [
    ['apps/web', '2.1.0'],
    ['apps/server', '1.5.3'],
  ] as const) {
    mkdirSync(join(root, dir, 'dist'), { recursive: true });
    writeFileSync(join(root, dir, 'package.json'), JSON.stringify({ name: dir, version }));
  }
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const read = (dir: string) =>
  JSON.parse(readFileSync(join(root, dir, 'dist', 'version.json'), 'utf8')) as Record<
    string,
    string
  >;

describe('stamping the version of a build (F36)', () => {
  it('writes the version of each app, the commit and the time, next to its build', () => {
    const now = new Date('2026-01-02T03:04:05.000Z');
    const sha = 'B'.repeat(40);
    stampVersions({ root, commit: sha, now });
    expect(read('apps/web')).toEqual({
      app: 'web',
      version: '2.1.0',
      commit: 'b'.repeat(40),
      builtAt: '2026-01-02T03:04:05.000Z',
    });
    expect(read('apps/server')).toMatchObject({ app: 'server', version: '1.5.3' });
  });

  it('each app takes its own version', () => {
    stampVersions({ root, commit: 'a'.repeat(40) });
    expect(read('apps/web').version).not.toBe(read('apps/server').version);
  });

  it('a commit that is not a hash is written as "unknown"', () => {
    for (const bad of [undefined, '', 'HEAD', 'main; rm -rf /', 'xyz', 'abc']) {
      expect(commitOf(bad), String(bad)).toBe('unknown');
    }
    expect(commitOf(' ABCDEF1 ')).toBe('abcdef1');
    stampVersions({ root, commit: 'no-es-un-hash' });
    expect(read('apps/web').commit).toBe('unknown');
  });

  it('refuses to stamp an app that was not built', () => {
    rmSync(join(root, 'apps/server/dist'), { recursive: true });
    expect(() => stampVersions({ root, commit: undefined })).toThrow(
      /Falta el build de apps\/server/,
    );
  });
});
