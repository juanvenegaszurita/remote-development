import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  bumpOf,
  compareVersions,
  latestVersion,
  nextVersion,
  parseLog,
  planRelease,
  release,
} from './release.mjs';

describe('how a commit moves a version (F38)', () => {
  it('breaking is major, feat is minor, the rest that ships is patch', () => {
    expect(bumpOf('feat(web): algo')).toBe('minor');
    expect(bumpOf('fix(server): algo')).toBe('patch');
    expect(bumpOf('refactor: algo')).toBe('patch');
    expect(bumpOf('perf(web): algo')).toBe('patch');
    expect(bumpOf('chore(deps): subir x')).toBe('patch');
    expect(bumpOf('feat(web)!: cambia la API')).toBe('major');
    expect(bumpOf('fix!: cambia todo')).toBe('major');
    expect(bumpOf('feat: algo', 'texto\n\nBREAKING CHANGE: se quita x')).toBe('major');
    expect(bumpOf('feat: algo', 'BREAKING-CHANGE: se quita x')).toBe('major');
  });

  it('what is not a Conventional Commit counts as a patch', () => {
    expect(bumpOf('Arreglo varias cosas')).toBe('patch');
    expect(bumpOf('Merge branch main')).toBe('patch');
  });

  it('docs, tests, style, ci and the release commits ask for nothing', () => {
    for (const subject of [
      'docs: guía',
      'test(web): más pruebas',
      'style: formato',
      'ci: workflow',
      'chore(release): web 1.0.1 [skip ci]',
    ]) {
      expect(bumpOf(subject), subject).toBeNull();
    }
  });

  it('versions are compared as numbers, not as text', () => {
    expect(compareVersions('1.10.0', '1.9.0')).toBeGreaterThan(0);
    expect(compareVersions('2.0.0', '10.0.0')).toBeLessThan(0);
    expect(compareVersions('1.2.3', '1.2.3')).toBe(0);
    expect(() => compareVersions('1.2', '1.2.3')).toThrow();
    expect(
      latestVersion(
        ['web-v1.9.0', 'web-v1.10.0', 'web-v1.2.0', 'server-v5.0.0', 'web-vx'],
        'web-v',
      ),
    ).toBe('1.10.0');
    expect(latestVersion(['server-v1.0.0'], 'web-v')).toBeNull();
  });

  it('goes up by the size of the change and resets what is below', () => {
    expect(nextVersion('1.4.7', 'patch')).toBe('1.4.8');
    expect(nextVersion('1.4.7', 'minor')).toBe('1.5.0');
    expect(nextVersion('1.4.7', 'major')).toBe('2.0.0');
    expect(() => nextVersion('x', 'patch')).toThrow();
  });

  it('reads the log of git', () => {
    const log =
      '\x1eaaa\x1ffeat(web): uno\x1fcuerpo\x1f\n\napps/web/a.ts\napps/web/b.ts\n' +
      '\x1ebbb\x1ffix: dos\x1f\x1f\n\ndocs/x.md\n';
    expect(parseLog(log)).toEqual([
      {
        hash: 'aaa',
        subject: 'feat(web): uno',
        body: 'cuerpo',
        files: ['apps/web/a.ts', 'apps/web/b.ts'],
      },
      { hash: 'bbb', subject: 'fix: dos', body: '', files: ['docs/x.md'] },
    ]);
    expect(parseLog('')).toEqual([]);
  });
});

describe('what a set of commits releases (F38)', () => {
  const commit = (subject: string, ...files: string[]) => ({ subject, body: '', files });
  const plan = (web: ReturnType<typeof commit>[], server: ReturnType<typeof commit>[], v = {}) =>
    planRelease({ commits: { web, server }, versions: { web: '1.0.0', server: '1.0.0', ...v } });

  it('each app goes up only for what ships in it', () => {
    const result = plan(
      [commit('fix(web): x', 'apps/web/src/a.ts')],
      [commit('feat(server): y', 'apps/server/src/b.ts')],
    );
    expect(result.web).toMatchObject({ current: '1.0.0', next: '1.0.1', bump: 'patch' });
    expect(result.server).toMatchObject({ next: '1.1.0', bump: 'minor' });
  });

  it('a change that is not in an app does not move it', () => {
    const result = plan([commit('feat: docs', 'docs/plan.md', 'README.md')], []);
    expect(result.web).toBeNull();
    expect(result.server).toBeNull();
    // Nor does a web change move the server.
    const onlyWeb = plan([], [commit('feat(web): x', 'apps/web/src/a.ts')]);
    expect(onlyWeb.server).toBeNull();
  });

  it('the shared package and the lockfile move both; the image only the server', () => {
    const both = commit('fix: compartido', 'packages/shared/src/x.ts');
    expect(plan([both], [both]).web?.next).toBe('1.0.1');
    expect(plan([both], [both]).server?.next).toBe('1.0.1');
    const lock = commit('chore(deps): sube', 'package-lock.json');
    expect(plan([lock], [lock])).toMatchObject({
      web: { next: '1.0.1' },
      server: { next: '1.0.1' },
    });
    const image = commit('fix(deploy): imagen', 'deploy/Dockerfile');
    expect(plan([image], [image]).web).toBeNull();
    expect(plan([image], [image]).server?.next).toBe('1.0.1');
  });

  it('the biggest change wins', () => {
    const result = plan(
      [
        commit('fix(web): a', 'apps/web/a.ts'),
        commit('feat(web): b', 'apps/web/b.ts'),
        commit('fix(web): c', 'apps/web/c.ts'),
      ],
      [],
    );
    expect(result.web).toMatchObject({ next: '1.1.0', bump: 'minor' });
    const major = plan(
      [commit('feat(web)!: d', 'apps/web/d.ts'), commit('feat(web): e', 'apps/web/e.ts')],
      [],
    );
    expect(major.web?.next).toBe('2.0.0');
  });

  it('tests and docs inside an app do not release it', () => {
    const result = plan(
      [
        commit('test(web): x', 'apps/web/src/a.test.ts'),
        commit('docs(web): y', 'apps/web/README.md'),
      ],
      [],
    );
    expect(result.web).toBeNull();
  });

  it('an app that never had a tag starts at 1.0.0', () => {
    const result = plan([commit('fix(web): x', 'apps/web/a.ts')], [], { web: null });
    expect(result.web).toMatchObject({ current: null, next: '1.0.0', bump: 'first' });
  });

  it('keeps what is in the release for the tag message', () => {
    const result = plan(
      [
        commit('fix(web): a', 'apps/web/a.ts'),
        commit('docs: no', 'apps/web/b.md'),
        commit('feat(web): c', 'apps/web/c.ts'),
      ],
      [],
    );
    expect(result.web?.subjects).toEqual(['fix(web): a', 'feat(web): c']);
  });
});

describe('releasing in a repository (F38)', () => {
  let root: string;
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const write = (file: string, text: string) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  };
  const commit = (message: string, ...files: string[]) => {
    for (const file of files) write(file, `${message}\n${Math.random()}\n`);
    git('add', '-A');
    git('commit', '-q', '-m', message);
  };
  const pkg = (dir: string) =>
    JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8')) as { version: string };
  const lock = () =>
    JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')) as {
      packages: Record<string, { version?: string }>;
    };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'devpod-release-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.com');
    git('config', 'commit.gpgsign', 'false');
    git('config', 'tag.gpgsign', 'false');
    write(
      'apps/web/package.json',
      '{\n  "name": "@devpod/web",\n  "version": "0.0.0",\n  "private": true\n}\n',
    );
    write('apps/server/package.json', '{\n  "name": "@devpod/server",\n  "version": "0.0.0"\n}\n');
    write(
      'package-lock.json',
      `${JSON.stringify(
        {
          name: 'devpod',
          lockfileVersion: 3,
          packages: {
            '': { name: 'devpod' },
            'apps/web': { name: '@devpod/web', version: '0.0.0' },
            'apps/server': { name: '@devpod/server', version: '0.0.0' },
          },
        },
        null,
        2,
      )}\n`,
    );
    commit('chore: base', 'README.md');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('a rehearsal changes nothing', () => {
    commit('feat(web): algo', 'apps/web/src/a.ts');
    const before = git('rev-parse', 'HEAD');
    const result = release({ root });
    expect(result).toMatchObject({ released: true, applied: false });
    expect(git('rev-parse', 'HEAD')).toBe(before);
    expect(git('tag', '--list')).toBe('');
    expect(pkg('apps/web').version).toBe('0.0.0');
  });

  it('the first release gives 1.0.0 to what changed, with its commit and its tag', () => {
    commit('feat(web): primero', 'apps/web/src/a.ts');
    commit('fix(server): primero', 'apps/server/src/a.ts');
    const result = release({ root, apply: true });
    expect(result.applied).toBe(true);
    expect(pkg('apps/web').version).toBe('1.0.0');
    expect(pkg('apps/server').version).toBe('1.0.0');
    // The lockfile says the same, and the rest of the files is as it was.
    expect(lock().packages['apps/web']?.version).toBe('1.0.0');
    expect(lock().packages['apps/server']?.version).toBe('1.0.0');
    expect(readFileSync(join(root, 'apps/web/package.json'), 'utf8')).toBe(
      '{\n  "name": "@devpod/web",\n  "version": "1.0.0",\n  "private": true\n}\n',
    );
    expect(git('tag', '--list').split('\n').sort()).toEqual(['server-v1.0.0', 'web-v1.0.0']);
    const subject = git('log', '-1', '--format=%s');
    expect(subject).toBe('chore(release): web 1.0.0, server 1.0.0 [skip ci]');
    // Both tags point at the release commit, which is what is deployed.
    expect(git('rev-list', '-n1', 'web-v1.0.0')).toBe(git('rev-parse', 'HEAD'));
    expect(git('rev-list', '-n1', 'server-v1.0.0')).toBe(git('rev-parse', 'HEAD'));
    expect(git('tag', '-l', '--format=%(contents)', 'web-v1.0.0')).toContain(
      '- feat(web): primero',
    );
    expect(git('status', '--porcelain')).toBe('');
  });

  it('then only what changed goes up', () => {
    commit('feat(web): a', 'apps/web/src/a.ts');
    commit('feat(server): a', 'apps/server/src/a.ts');
    release({ root, apply: true });
    commit('fix(web): b', 'apps/web/src/b.ts');
    const second = release({ root, apply: true });
    expect(second.plan.web).toMatchObject({ current: '1.0.0', next: '1.0.1' });
    expect(second.plan.server).toBeNull();
    expect(pkg('apps/web').version).toBe('1.0.1');
    expect(pkg('apps/server').version).toBe('1.0.0');
    expect(git('tag', '--list').split('\n').sort()).toEqual([
      'server-v1.0.0',
      'web-v1.0.0',
      'web-v1.0.1',
    ]);
    commit('feat(server)!: rompe', 'apps/server/src/c.ts');
    expect(release({ root, apply: true }).plan.server?.next).toBe('2.0.0');
  });

  it('a push of only docs makes no version, no commit and no tag', () => {
    commit('feat(web): a', 'apps/web/src/a.ts');
    commit('feat(server): a', 'apps/server/src/a.ts');
    release({ root, apply: true });
    const head = git('rev-parse', 'HEAD');
    commit('docs: nota', 'docs/nota.md');
    const docsHead = git('rev-parse', 'HEAD');
    const result = release({ root, apply: true });
    expect(result).toMatchObject({ released: false, applied: false });
    expect(git('rev-parse', 'HEAD')).toBe(docsHead);
    expect(docsHead).not.toBe(head);
    expect(git('tag', '--list').split('\n')).toHaveLength(2);
  });

  it('running it again right away releases nothing (the release commit does not count)', () => {
    commit('feat(web): a', 'apps/web/src/a.ts');
    release({ root, apply: true });
    expect(release({ root, apply: true }).released).toBe(false);
  });

  it('a change of the pod image releases the server and not the web', () => {
    commit('feat(web): a', 'apps/web/src/a.ts');
    commit('feat(server): a', 'apps/server/src/a.ts');
    release({ root, apply: true });
    commit('fix(deploy): imagen', 'deploy/Dockerfile');
    const result = release({ root, apply: true });
    expect(result.plan.web).toBeNull();
    expect(result.plan.server?.next).toBe('1.0.1');
  });

  it('refuses to release with changes that are not committed', () => {
    commit('feat(web): a', 'apps/web/src/a.ts');
    write('apps/web/src/sucio.ts', 'sin commit');
    expect(() => release({ root, apply: true })).toThrow(/sin commitear/);
    expect(git('tag', '--list')).toBe('');
  });
});
