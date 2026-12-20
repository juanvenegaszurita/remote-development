import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cursorBwrapArgs } from '../src/agent/cursorRunner.js';
import { checkSandbox, nodeDirs } from '../src/devtools/sandbox.js';

/** The sandbox only runs where the pod (or this machine) lets bubblewrap make namespaces. */
const bwrapWorks = (() => {
  try {
    checkSandbox();
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!bwrapWorks)('the Cursor sandbox, with the real bubblewrap (F22)', () => {
  let base: string;
  let alpha: string;
  let beta: string;
  let home: string;
  let data: string;

  beforeAll(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'devpod-cursor-sbx-')));
    alpha = join(base, 'projects', 'alpha');
    beta = join(base, 'projects', 'beta');
    data = join(base, 'data');
    home = join(base, 'home');
    for (const dir of [alpha, beta, data, join(home, '.cursor'), join(home, '.claude')]) {
      mkdirSync(dir, { recursive: true });
    }
    writeFileSync(join(alpha, 'mine.txt'), 'alpha');
    writeFileSync(join(beta, 'theirs.txt'), 'beta secret');
    writeFileSync(join(data, 'devpod.sqlite'), 'database');
    writeFileSync(join(home, '.claude', 'credentials'), 'claude secret');
    writeFileSync(join(home, '.cursor', 'cli-config.json'), '{}');
  });
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  /** Runs a shell line the way the turn runs `cursor-agent`, inside the sandbox. */
  const inside = (script: string) =>
    spawnSync(
      'bwrap',
      [
        ...cursorBwrapArgs({
          projectDir: alpha,
          home,
          env: { HOME: home, PATH: '/usr/bin:/bin' },
        }),
        ...nodeDirs().flatMap((dir) => ['--ro-bind', dir, dir]),
        '--',
        'sh',
        '-c',
        script,
      ],
      { encoding: 'utf8', timeout: 20_000 },
    );

  it('sees its own project, can write in it, and keeps what Cursor keeps in its folder', () => {
    const result = inside(
      `cat ${alpha}/mine.txt && echo " " && echo edited > ${alpha}/new.txt && cat ${home}/.cursor/cli-config.json && echo ok > ${home}/.cursor/chat`,
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('alpha');
  });

  it("does not see the other projects, the data of DevPod or Claude's files", () => {
    for (const path of [
      join(beta, 'theirs.txt'),
      join(data, 'devpod.sqlite'),
      join(home, '.claude', 'credentials'),
    ]) {
      const result = inside(`cat ${path}`);
      expect(result.status, path).not.toBe(0);
      expect(result.stdout).not.toContain('secret');
    }
    const listing = inside(`ls ${base}/projects; ls ${home}`);
    expect(listing.stdout).not.toContain('beta');
    expect(listing.stdout).not.toContain('.claude');
  });

  it('cannot change the system, and keeps nothing it writes outside its two folders', () => {
    expect(inside('echo x > /usr/evil').status).not.toBe(0);
    expect(inside(`echo x > ${home}/stray && cat ${home}/stray`).status).toBe(0);
    // The home is a fresh one each time: what was written outside .cursor is gone.
    expect(inside(`cat ${home}/stray`).status).not.toBe(0);
  });
});
