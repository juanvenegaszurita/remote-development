import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { askpassScript, tokenEnv, TOKEN_ENV } from '../src/git/askpass.js';
import { bootstrapProject, type GraphifyRunner } from '../src/projects/bootstrap.js';

const TOKEN = 'github_pat_11BOOTSTRAPTESTTOKEN000000';
const author = { name: 'DevPod Test', email: 'devpod@test' };

let base: string;
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();

/** Stands in for graphify: writes what `install --project` and `update .` produce. */
const fakeGraphify: GraphifyRunner = async (args, cwd) => {
  if (args[0] === 'install') {
    mkdirSync(join(cwd, '.claude', 'skills', 'graphify'), { recursive: true });
    writeFileSync(join(cwd, '.claude', 'skills', 'graphify', 'SKILL.md'), '# graphify\n');
    writeFileSync(join(cwd, 'CLAUDE.md'), '## graphify\n');
  } else if (args[0] === 'update') {
    mkdirSync(join(cwd, 'graphify-out'), { recursive: true });
    writeFileSync(join(cwd, 'graphify-out', 'graph.json'), '{}');
  }
};

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'devpod-bootstrap-'));
  mkdirSync(join(base, 'projects'));
  // Empty remote
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', join(base, 'empty.git')]);
  // Remote with code
  const seed = join(base, 'seed');
  mkdirSync(seed);
  git(seed, 'init', '-q', '-b', 'main');
  writeFileSync(join(seed, 'index.js'), 'console.log(1)\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-q', '-m', 'feat: code');
  execFileSync('git', ['clone', '-q', '--bare', seed, join(base, 'code.git')]);
});

afterAll(() => rmSync(base, { recursive: true, force: true }));

function expectReady(dir: string): void {
  expect(git(dir, 'status', '--porcelain')).toBe('');
  expect(existsSync(join(dir, 'graphify-out', 'graph.json'))).toBe(true);
  expect(readFileSync(join(dir, '.git', 'info', 'exclude'), 'utf8')).toContain('graphify-out/');
  // No credentials stored anywhere in the clone.
  expect(git(dir, 'remote', 'get-url', 'origin')).not.toContain(TOKEN);
  expect(readFileSync(join(dir, '.git', 'config'), 'utf8')).not.toContain(TOKEN);
  expect(readFileSync(join(dir, '.git', 'config'), 'utf8')).not.toMatch(/askpass/i);
}

describe('bootstrapProject', () => {
  it('initializes an empty remote with a first commit and Graphify', async () => {
    const dir = join(base, 'projects', 'empty');
    const result = await bootstrapProject(
      { dir, cloneUrl: join(base, 'empty.git'), token: TOKEN, projectName: 'Mi App', author },
      fakeGraphify,
    );
    expect(result).toEqual({ initializedEmptyRepo: true, graphifyCommit: true });
    expectReady(dir);
    expect(readFileSync(join(dir, 'README.md'), 'utf8')).toBe('# Mi App\n');
    expect(git(dir, 'branch', '--show-current')).toBe('main');
    expect(git(dir, 'log', '--format=%s|%an <%ae>')).toBe(
      [
        'chore: set up Graphify for Claude Code|DevPod Test <devpod@test>',
        'chore: initial commit|DevPod Test <devpod@test>',
      ].join('\n'),
    );
  });

  it('clones a remote with code and commits only the Graphify setup', async () => {
    const dir = join(base, 'projects', 'code');
    const result = await bootstrapProject(
      { dir, cloneUrl: join(base, 'code.git'), token: TOKEN, projectName: 'Code', author },
      fakeGraphify,
    );
    expect(result).toEqual({ initializedEmptyRepo: false, graphifyCommit: true });
    expectReady(dir);
    expect(git(dir, 'log', '--format=%s')).toBe(
      'chore: set up Graphify for Claude Code\nfeat: code',
    );
    expect(git(dir, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort()).toEqual([
      '.claude/skills/graphify/SKILL.md',
      'CLAUDE.md',
    ]);
    expect(existsSync(join(dir, 'README.md'))).toBe(false);
  });

  it('refuses an existing folder', async () => {
    const dir = join(base, 'projects', 'taken');
    mkdirSync(dir);
    await expect(
      bootstrapProject(
        { dir, cloneUrl: join(base, 'code.git'), token: TOKEN, projectName: 'x', author },
        fakeGraphify,
      ),
    ).rejects.toThrow(/already exists/);
  });

  it('redacts the token when git fails', async () => {
    const dir = join(base, 'projects', 'missing');
    const error = await bootstrapProject(
      { dir, cloneUrl: join(base, `nope-${TOKEN}.git`), token: TOKEN, projectName: 'x', author },
      fakeGraphify,
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).not.toContain(TOKEN);
    expect(String(error)).toContain('[redacted]');
  });

  it('propagates a graphify failure', async () => {
    const dir = join(base, 'projects', 'graphfail');
    const failing: GraphifyRunner = async () => {
      throw new Error('graphify exploded');
    };
    await expect(
      bootstrapProject(
        { dir, cloneUrl: join(base, 'code.git'), token: TOKEN, projectName: 'x', author },
        failing,
      ),
    ).rejects.toThrow('graphify exploded');
  });
});

describe('askpass helper', () => {
  it('answers the username and the token from the environment only', async () => {
    const script = await askpassScript();
    expect(readFileSync(script, 'utf8')).not.toContain(TOKEN);
    const env: NodeJS.ProcessEnv = { PATH: process.env['PATH'], ...(await tokenEnv(TOKEN)) };
    expect(env[TOKEN_ENV]).toBe(TOKEN);
    const ask = (prompt: string) =>
      execFileSync(script, [prompt], { env, encoding: 'utf8' }).trim();
    expect(ask("Username for 'https://github.com': ")).toBe('x-access-token');
    expect(ask("Password for 'https://x-access-token@github.com': ")).toBe(TOKEN);
  });
});
