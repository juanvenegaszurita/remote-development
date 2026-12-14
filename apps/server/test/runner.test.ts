import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StreamEvent } from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { claudeArgs, claudeEnv, createRunner, type RunnerOptions } from '../src/agent/runner.js';

const FAKE = join(import.meta.dirname, 'helpers', 'fake-claude.mjs');
const OAUTH = 'sk-ant-oat01-FAKEOAUTHTOKEN';

const parentEnv: NodeJS.ProcessEnv = {
  PATH: process.env['PATH'],
  HOME: '/home/dev',
  CLAUDE_CODE_OAUTH_TOKEN: OAUTH,
  DISABLE_AUTOUPDATER: '1',
  ANTHROPIC_API_KEY: 'sk-ant-api-MUST-NOT-PASS',
  MASTER_KEY: 'master-MUST-NOT-PASS',
  DEVPOD_GIT_TOKEN: 'github_pat_MUST_NOT_PASS',
  GITHUB_TOKEN: 'ghp_MUST_NOT_PASS',
  COOLIFY_API_TOKEN: 'coolify-MUST-NOT-PASS',
  APP_PASSWORD: 'pw-MUST-NOT-PASS',
};

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'devpod-runner-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function runner(extra: RunnerOptions = {}) {
  return createRunner({ command: [process.execPath, FAKE], env: parentEnv, ...extra });
}

interface FakeCall {
  argv: string[];
  env: Record<string, string>;
  prompt: string;
  cwd: string;
}
const call = (): FakeCall =>
  JSON.parse(readFileSync(join(dir, '.fake-claude.json'), 'utf8')) as FakeCall;

async function run(prompt: string, extra: RunnerOptions = {}, resumeSessionId?: string) {
  const events: StreamEvent[] = [];
  const handle = runner(extra).runTurn({
    projectDir: dir,
    prompt,
    resumeSessionId,
    onEvent: (e) => events.push(e),
  });
  return { handle, events, outcome: await handle.done };
}

describe('claudeEnv', () => {
  it('keeps only the allowlist and never the API key', () => {
    const env = claudeEnv(parentEnv);
    expect(Object.keys(env).sort()).toEqual(
      ['CLAUDE_CODE_OAUTH_TOKEN', 'DISABLE_AUTOUPDATER', 'HOME', 'PATH'].sort(),
    );
  });
});

describe('runTurn', () => {
  it('runs claude -p in the project folder with the agreed flags and the prompt on stdin', async () => {
    const { outcome } = await run('-h ¿qué hace este repo? "comillas" $(rm -rf /)');
    expect(outcome.status).toBe('completed');
    const recorded = call();
    expect(recorded.cwd).toBe(dir);
    expect(recorded.prompt).toBe('-h ¿qué hace este repo? "comillas" $(rm -rf /)');
    expect(recorded.argv).toEqual([
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--permission-mode',
      'acceptEdits',
      '--settings',
      JSON.stringify({ sandbox: { filesystem: { allowRead: [dir] } } }),
    ]);
    expect(recorded.argv).not.toContain('--bare');
  });

  it('adds --resume with the session id', async () => {
    const id = '3f2b1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
    const { outcome } = await run('hola', {}, id);
    expect(call().argv.slice(-2)).toEqual(['--resume', id]);
    expect(outcome.claudeSessionId).toBe(id);
  });

  it('refuses a --resume that is not a UUID (it could be read as a flag)', () => {
    for (const bad of ['--dangerously-skip-permissions', 'abc-123', '', ' x']) {
      expect(() => claudeArgs('/workspace/projects/a', bad)).toThrow(/UUID/);
    }
  });

  it('passes the OAuth token and none of the server secrets', async () => {
    await run('hola');
    const { env } = call();
    expect(env['CLAUDE_CODE_OAUTH_TOKEN']).toBe(OAUTH);
    for (const name of [
      'ANTHROPIC_API_KEY',
      'MASTER_KEY',
      'DEVPOD_GIT_TOKEN',
      'GITHUB_TOKEN',
      'COOLIFY_API_TOKEN',
      'APP_PASSWORD',
    ]) {
      expect(env[name]).toBeUndefined();
    }
    expect(JSON.stringify(env)).not.toContain('MUST');
  });

  it('streams the parsed events of a real fixture and returns the session id', async () => {
    const { events, outcome } = await run('replay:explain-repo.jsonl');
    expect(events[0]?.type).toBe('session_init');
    expect(events.at(-1)?.type).toBe('turn_result');
    expect(events.filter((e) => e.type === 'tool_use')).toHaveLength(2);
    expect(outcome).toMatchObject({
      status: 'completed',
      exitCode: 0,
      claudeSessionId: '6361a41b-5d19-4228-baeb-7c99e68eb18a',
      warnings: [],
    });
    expect(outcome.result?.numTurns).toBe(3);
  });

  it('stops the turn when the sandbox is unavailable', async () => {
    const { events, outcome } = await run('replay:explain-sandbox-unavailable.jsonl');
    expect(events.some((e) => e.type === 'sandbox_unavailable')).toBe(true);
    expect(outcome.status).toBe('sandbox_unavailable');
  });

  it('stop() sends SIGINT and the turn ends as stopped', async () => {
    const events: StreamEvent[] = [];
    const handle = runner().runTurn({
      projectDir: dir,
      prompt: 'hang',
      onEvent: (e) => {
        events.push(e);
        if (e.type === 'session_init') handle.stop();
      },
    });
    const outcome = await handle.done;
    expect(outcome.status).toBe('stopped');
    expect(outcome.claudeSessionId).toBe('fa4e0000-0000-4000-8000-000000000001');
    expect(readFileSync(join(dir, '.fake-claude-signals'), 'utf8')).toBe('SIGINT\n');
  });

  it('ends the processes the CLI left running in the background', async () => {
    const { outcome } = await run('orphan');
    expect(outcome.status).toBe('completed');
    const pid = Number(readFileSync(join(dir, '.fake-orphan-pid'), 'utf8'));
    const alive = () => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    for (let i = 0; i < 50 && alive(); i++) await new Promise((r) => setTimeout(r, 20));
    expect(alive()).toBe(false);
  });

  it('escalates to SIGTERM when SIGINT is ignored', async () => {
    const handle = runner({ stopGraceMs: 200, killGraceMs: 2000 }).runTurn({
      projectDir: dir,
      prompt: 'hang-ignore-sigint',
      onEvent: (e) => {
        if (e.type === 'session_init') handle.stop();
      },
    });
    const outcome = await handle.done;
    expect(outcome.status).toBe('stopped');
    expect(readFileSync(join(dir, '.fake-claude-signals'), 'utf8')).toBe('SIGINT\nSIGTERM\n');
  });

  it('stops turns that take too long', async () => {
    const { outcome } = await run('hang', { maxTurnMs: 300 });
    expect(outcome.status).toBe('stopped');
  });

  it('reports a crash with stderr and without the OAuth token', async () => {
    const { outcome } = await run('crash');
    expect(outcome.status).toBe('failed');
    expect(outcome.exitCode).toBe(1);
    expect(outcome.stderr).toContain('boom with [redacted]');
    expect(outcome.stderr).not.toContain(OAUTH);
  });

  it('reports a missing executable as failed', async () => {
    const handle = createRunner({ command: [join(dir, 'no-such-claude')], env: parentEnv }).runTurn(
      {
        projectDir: dir,
        prompt: 'x',
        onEvent: () => undefined,
      },
    );
    const outcome = await handle.done;
    expect(outcome.status).toBe('failed');
    expect(outcome.error).toMatch(/ENOENT/);
    expect(existsSync(join(dir, '.fake-claude.json'))).toBe(false);
  });

  it('refuses a relative project folder', () => {
    expect(() =>
      runner().runTurn({ projectDir: 'relative/dir', prompt: 'x', onEvent: () => undefined }),
    ).toThrow(/absolute/);
  });
});

describe('test tools of a turn (F7)', () => {
  it('passes only DevPod MCP servers and the instruction, and removes the turn folder', async () => {
    const { createDevTools } = await import('../src/devtools/turn.js');
    const folders: string[] = [];
    const tools = createDevTools({
      browser: { playwrightMcp: '/opt/pw/cli.js', browsersPath: '/opt/ms-playwright' },
      tmp: dir,
    });
    const devTools = {
      prepare(projectDir: string) {
        const prepared = tools.prepare(projectDir);
        const config = prepared.args[prepared.args.indexOf('--mcp-config') + 1] ?? '';
        const run = /--run","([^"]+)"/.exec(config)?.[1];
        if (run) folders.push(run);
        return prepared;
      },
    };
    const { outcome } = await run('hola', { devTools }, '11111111-2222-3333-4444-555555555555');
    expect(outcome.status).toBe('completed');
    const { argv } = call();
    const config = JSON.parse(argv[argv.indexOf('--mcp-config') + 1] ?? '{}') as {
      mcpServers: Record<string, { command: string; args: string[] }>;
    };
    expect(Object.keys(config.mcpServers)).toEqual(['devpod', 'browser']);
    expect(argv).toContain('--strict-mcp-config');
    expect(argv[argv.indexOf('--append-system-prompt') + 1]).toContain('mcp__devpod__app_start');
    // --resume still closes the arguments, after the tools.
    expect(argv.indexOf('--resume')).toBeGreaterThan(argv.indexOf('--strict-mcp-config'));
    const browser = config.mcpServers['browser'];
    expect(browser?.command).toBe('bwrap');
    expect(browser?.args).toContain('--unshare-all');
    expect(browser?.args).not.toContain('--share-net');
    expect(browser?.args.at(-1)).toBe('/opt/pw/cli.js');
    expect(browser?.args.join(' ')).toContain('UNIX-CONNECT:/run/devpod/4509.sock');
    // The turn folder is gone once the CLI exits.
    expect(folders).toHaveLength(1);
    expect(existsSync(folders[0] ?? '')).toBe(false);
  });

  it('with runtimes, Claude gets the mise shims first in PATH and the apps see them', async () => {
    const { createDevTools } = await import('../src/devtools/turn.js');
    const data = join(dir, 'mise-data');
    const devTools = createDevTools({
      browser: { playwrightMcp: '/opt/pw/cli.js', browsersPath: '/opt/ms-playwright' },
      mise: { bin: '/opt/mise/bin/mise', dataDir: data },
      tmp: dir,
    });
    await run('hola', { devTools });
    const { argv, env } = call();
    expect(env['PATH']?.split(':')[0]).toBe(join(data, 'shims'));
    expect(env['MISE_DATA_DIR']).toBe(data);
    expect(env['MISE_TRUSTED_CONFIG_PATHS']).toBe(dir);
    expect(env['MISE_AUTO_INSTALL']).toBe('false');
    expect(JSON.stringify(env)).not.toContain('MUST');
    const config = JSON.parse(argv[argv.indexOf('--mcp-config') + 1] ?? '{}') as {
      mcpServers: Record<string, { args: string[] }>;
    };
    const devpod = config.mcpServers['devpod']?.args ?? [];
    expect(devpod[devpod.indexOf('--path') + 1]?.split(':')[0]).toBe(join(data, 'shims'));
    expect(devpod.join(' ')).toContain(`--ro ${data}`);
    // The shims point to the mise binary: outside /usr it is mounted too.
    expect(devpod.join(' ')).toContain('--ro /opt/mise/bin');
    expect(devpod.slice(-4)).toEqual(['--mise', '/opt/mise/bin/mise', '--mise-data', data]);
    // The browser runs its own Node, not the project's.
    const browser = config.mcpServers['browser']?.args ?? [];
    expect(browser[browser.indexOf('PATH') + 1]).not.toContain('shims');
    expect(argv[argv.indexOf('--append-system-prompt') + 1]).toContain('runtimes_install');
    expect(existsSync(join(data, 'shims'))).toBe(true);
  });

  it('a turn without test tools passes no MCP configuration', async () => {
    await run('hola');
    expect(call().argv).not.toContain('--mcp-config');
  });
});
