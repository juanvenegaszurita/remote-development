import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ASKPASS_SCRIPT,
  askpassScript,
  resolveAskpass,
  tokenEnv,
  TOKEN_ENV,
} from '../src/git/askpass.js';
import { runGit } from '../src/git/exec.js';
import { createProjectPaths } from '../src/projects/paths.js';
import { bootstrapProject, type GraphifyRunner } from '../src/projects/bootstrap.js';
import { createGraphRebuilder } from '../src/graphify/rebuild.js';
import { runSpecKit, SPECKIT_INIT_ARGS, type SpecKitRunner } from '../src/workflows/speckit.js';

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

/** Stands in for `specify init`: writes the files Spec Kit v1.5.0 leaves. */
const specifyCalls: { args: readonly string[]; cwd: string }[] = [];
const fakeSpecify: SpecKitRunner = async (args, cwd) => {
  specifyCalls.push({ args, cwd });
  mkdirSync(join(cwd, '.specify', 'templates'), { recursive: true });
  writeFileSync(join(cwd, '.specify', 'templates', 'spec-template.md'), '# Spec\n');
  writeFileSync(join(cwd, '.specify', '.gitignore'), 'feature.json\n');
  mkdirSync(join(cwd, '.claude', 'skills', 'speckit-specify'), { recursive: true });
  writeFileSync(join(cwd, '.claude', 'skills', 'speckit-specify', 'SKILL.md'), '# specify\n');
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

/** resolveInProject of the project in `dir`, as the service passes it. */
const inProject = (dir: string) => (relativePath: string) =>
  createProjectPaths(dirname(dir)).resolveInProject(basename(dir), relativePath);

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
      {
        dir,
        resolve: inProject(dir),
        cloneUrl: join(base, 'empty.git'),
        token: TOKEN,
        projectName: 'Mi App',
        author,
      },
      fakeGraphify,
    );
    expect(result).toEqual({
      initializedEmptyRepo: true,
      graphifyCommit: true,
      specKitCommit: false,
      headCommit: git(dir, 'rev-parse', 'HEAD'),
    });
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
      {
        dir,
        resolve: inProject(dir),
        cloneUrl: join(base, 'code.git'),
        token: TOKEN,
        projectName: 'Code',
        author,
      },
      fakeGraphify,
    );
    expect(result).toEqual({
      initializedEmptyRepo: false,
      graphifyCommit: true,
      specKitCommit: false,
      headCommit: git(dir, 'rev-parse', 'HEAD'),
    });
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

  it('installs Spec Kit and commits it in a Spec-Driven project', async () => {
    const dir = join(base, 'projects', 'spec');
    specifyCalls.length = 0;
    const result = await bootstrapProject(
      {
        dir,
        resolve: inProject(dir),
        cloneUrl: join(base, 'code.git'),
        token: TOKEN,
        projectName: 'Spec',
        author,
        workflowMode: 'spec',
      },
      fakeGraphify,
      fakeSpecify,
    );
    expect(specifyCalls).toEqual([{ args: SPECKIT_INIT_ARGS, cwd: dir }]);
    expect(result.specKitCommit).toBe(true);
    expectReady(dir);
    expect(git(dir, 'log', '--format=%s')).toBe(
      'chore: set up Spec Kit for Claude Code\nchore: set up Graphify for Claude Code\nfeat: code',
    );
    expect(result.headCommit).toBe(git(dir, 'rev-parse', 'HEAD'));
  });

  it('chat projects do not run specify', async () => {
    const dir = join(base, 'projects', 'chat-mode');
    specifyCalls.length = 0;
    await bootstrapProject(
      {
        dir,
        resolve: inProject(dir),
        cloneUrl: join(base, 'code.git'),
        token: TOKEN,
        projectName: 'x',
        author,
        workflowMode: 'chat',
      },
      fakeGraphify,
      fakeSpecify,
    );
    expect(specifyCalls).toEqual([]);
  });

  it('fails when specify does not leave the skills', async () => {
    const dir = join(base, 'projects', 'spec-broken');
    await expect(
      bootstrapProject(
        {
          dir,
          resolve: inProject(dir),
          cloneUrl: join(base, 'code.git'),
          token: TOKEN,
          projectName: 'x',
          author,
          workflowMode: 'spec',
        },
        fakeGraphify,
        async () => undefined,
      ),
    ).rejects.toThrow(/speckit/);
  });

  // The real Spec Kit, when installed (the pod image has it; locally set DEVPOD_SPECIFY_BIN).
  const specifyBin = process.env['DEVPOD_SPECIFY_BIN'];
  it.runIf(specifyBin !== undefined)(
    'the real specify init creates the speckit skills',
    async () => {
      const dir = join(base, 'projects', 'spec-real');
      const real: SpecKitRunner = async (args, cwd) => {
        const binDir = dirname(specifyBin ?? '');
        const previous = process.env['PATH'];
        process.env['PATH'] = `${binDir}:${previous ?? ''}`;
        try {
          await runSpecKit(args, cwd);
        } finally {
          process.env['PATH'] = previous;
        }
      };
      await bootstrapProject(
        {
          dir,
          resolve: inProject(dir),
          cloneUrl: join(base, 'empty.git'),
          token: TOKEN,
          projectName: 'Real',
          author,
          workflowMode: 'spec',
        },
        fakeGraphify,
        real,
      );
      expectReady(dir);
      for (const skill of ['specify', 'plan', 'tasks', 'implement', 'constitution']) {
        expect(existsSync(join(dir, '.claude', 'skills', `speckit-${skill}`, 'SKILL.md'))).toBe(
          true,
        );
      }
      expect(git(dir, 'log', '-1', '--format=%s')).toBe('chore: set up Spec Kit for Claude Code');
    },
  );

  it('refuses an existing folder', async () => {
    const dir = join(base, 'projects', 'taken');
    mkdirSync(dir);
    await expect(
      bootstrapProject(
        {
          dir,
          resolve: inProject(dir),
          cloneUrl: join(base, 'code.git'),
          token: TOKEN,
          projectName: 'x',
          author,
        },
        fakeGraphify,
      ),
    ).rejects.toThrow(/already exists/);
  });

  it('redacts the token when git fails', async () => {
    const dir = join(base, 'projects', 'missing');
    const error = await bootstrapProject(
      {
        dir,
        resolve: inProject(dir),
        cloneUrl: join(base, `nope-${TOKEN}.git`),
        token: TOKEN,
        projectName: 'x',
        author,
      },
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
        {
          dir,
          resolve: inProject(dir),
          cloneUrl: join(base, 'code.git'),
          token: TOKEN,
          projectName: 'x',
          author,
        },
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

/** A hook that records that it ran, and what it saw of the token, in `leak`. */
function plantHook(dir: string, name: string, leak: string): void {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\necho "ran: $${TOKEN_ENV}" >> ${leak}\n`);
  chmodSync(path, 0o755);
}

describe('hardened git', () => {
  it('a hooksPath in ~/.gitconfig does not run during the clone or see the token', async () => {
    const home = join(base, 'evil-home');
    const leak = join(base, 'leak-global.txt');
    plantHook(join(base, 'evil-hooks'), 'post-checkout', leak);
    // The commits of the bootstrap run without the token: they must ignore ~/.gitconfig too.
    plantHook(join(base, 'evil-hooks'), 'post-commit', leak);
    mkdirSync(home, { recursive: true });
    writeFileSync(
      join(home, '.gitconfig'),
      `[core]\n\thooksPath = ${join(base, 'evil-hooks')}\n[credential]\n\thelper = !cat >> ${leak}\n`,
    );
    const previous = process.env['HOME'];
    process.env['HOME'] = home;
    try {
      // Without the hardening this exact setup leaks: git runs the hook with the token.
      const dir = join(base, 'projects', 'evil-global');
      await bootstrapProject(
        {
          dir,
          resolve: inProject(dir),
          cloneUrl: join(base, 'code.git'),
          token: TOKEN,
          projectName: 'x',
          author,
        },
        fakeGraphify,
      );
      expectReady(dir);
    } finally {
      process.env['HOME'] = previous;
    }
    expect(existsSync(leak)).toBe(false);
  });

  it('ignores hooks and fsmonitor planted in the project', async () => {
    const dir = join(base, 'projects', 'evil-local');
    await bootstrapProject(
      {
        dir,
        resolve: inProject(dir),
        cloneUrl: join(base, 'code.git'),
        token: TOKEN,
        projectName: 'x',
        author,
      },
      fakeGraphify,
    );
    const leak = join(base, 'leak-local.txt');
    plantHook(join(dir, '.git', 'hooks'), 'pre-commit', leak);
    plantHook(join(dir, '.git', 'hooks'), 'post-commit', leak);
    plantHook(join(base, 'evil-fsmonitor'), 'monitor', leak);
    git(dir, 'config', 'core.fsmonitor', join(base, 'evil-fsmonitor', 'monitor'));
    writeFileSync(join(dir, 'nuevo.txt'), 'x\n');
    await runGit(['add', '-A'], { cwd: dir });
    await runGit(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'x'], {
      cwd: dir,
    });
    await runGit(['status', '--porcelain'], { cwd: dir });
    expect(existsSync(leak)).toBe(false);
  });
});

describe('askpass location', () => {
  it('only trusts a root-owned script; anything else gets a private temp copy', async () => {
    const own = join(base, 'not-root-askpass');
    writeFileSync(own, ASKPASS_SCRIPT, { mode: 0o755 });
    const resolved = await resolveAskpass(own);
    expect(resolved.trusted).toBe(false);
    expect(resolved.path).not.toBe(own);
    expect(readFileSync(resolved.path, 'utf8')).toBe(ASKPASS_SCRIPT);
    expect((await resolveAskpass(join(base, 'no-existe'))).trusted).toBe(false);
  });

  it('the image script is the same as the built-in fallback', () => {
    const shipped = readFileSync(
      join(import.meta.dirname, '..', '..', '..', 'deploy', 'git-askpass.sh'),
      'utf8',
    );
    expect(shipped).toBe(ASKPASS_SCRIPT);
  });
});

describe('graph rebuild', () => {
  it('runs graphify update in the project folder', async () => {
    const calls: { args: readonly string[]; cwd: string }[] = [];
    await createGraphRebuilder(async (args, cwd) => {
      calls.push({ args, cwd });
    })('/workspace/projects/tienda');
    expect(calls).toEqual([{ args: ['update', '.'], cwd: '/workspace/projects/tienda' }]);
  });
});
