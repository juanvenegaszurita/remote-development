import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3, { type Database } from 'better-sqlite3';
import {
  appStatusSchema,
  cursorCheckSchema,
  cursorSessionSchema,
  sessionDtoSchema,
  streamEventSchema,
  type StreamEvent,
} from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CursorStreamParser } from '../src/agent/cursorParser.js';
import {
  CURSOR_MAX_PROMPT,
  createCursorRunner,
  cursorArgs,
  cursorBwrapArgs,
  cursorEnv,
} from '../src/agent/cursorRunner.js';
import { TurnQueue } from '../src/agent/queue.js';
import { createRunner } from '../src/agent/runner.js';
import {
  createSessionService,
  isCursorAuthFailure,
  type SessionService,
} from '../src/agent/sessions.js';
import { buildApp } from '../src/app.js';
import {
  checkCursorKey,
  createCursorAuth,
  createCursorInstalledCheck,
} from '../src/cursor/auth.js';
import { Vault } from '../src/credentials/vault.js';
import { migrate } from '../src/db/migrate.js';
import { createProjectPaths } from '../src/projects/paths.js';
import { openAccess } from './helpers/auth.js';

const FAKE = join(import.meta.dirname, 'helpers', 'fake-cursor-agent.mjs');
const FAKE_CLAUDE = join(import.meta.dirname, 'helpers', 'fake-claude.mjs');
const FIXTURES = join(import.meta.dirname, 'fixtures');
const CHAT = '9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d';
const KEY = 'good-key-0123456789';

const fixtureLines = (name: string): string[] =>
  readFileSync(join(FIXTURES, name), 'utf8')
    .split('\n')
    .filter((line) => line !== '');

function parseAll(name: string) {
  const parser = new CursorStreamParser();
  const events = fixtureLines(name).flatMap((line) => parser.parseLine(line));
  return { events, parser };
}

describe('the Cursor stream (F22)', () => {
  it('becomes the same events the PWA already shows for Claude', () => {
    const { events, parser } = parseAll('cursor-explain-repo.jsonl');
    expect(events.map((e) => e.type)).toEqual([
      'session_init',
      'text_delta',
      'tool_use',
      'tool_result',
      'text_delta',
      'turn_result',
    ]);
    // Every event is one the shared schema knows, so the socket can send it as it is.
    for (const event of events) expect(streamEventSchema.safeParse(event).success).toBe(true);
    expect(events[0]).toMatchObject({
      type: 'session_init',
      claudeSessionId: CHAT,
      model: 'Claude 4 Sonnet',
      apiKeySource: 'env',
      sandboxEnabled: true,
    });
    // Cursor's `path` is Claude's `file_path`, so the card and its summary look the same.
    expect(events[2]).toMatchObject({
      type: 'tool_use',
      toolUseId: 'call_1',
      name: 'Read',
      input: { file_path: 'README.md' },
      summary: 'README.md',
    });
    expect(events[3]).toMatchObject({
      type: 'tool_result',
      toolUseId: 'call_1',
      isError: false,
      output: '# Prueba\nUna app de ejemplo.',
    });
    expect(events[5]).toMatchObject({
      type: 'turn_result',
      claudeSessionId: CHAT,
      isError: false,
      result: 'Es una app de ejemplo.',
      durationMs: 5234,
      costUsd: null,
    });
    expect(parser.warnings).toEqual([]);
  });

  it('names writes, commands and generic tools, and tells a failure from a success', () => {
    const { events } = parseAll('cursor-edit-file.jsonl');
    const uses = events.filter(
      (e): e is Extract<StreamEvent, { type: 'tool_use' }> => e.type === 'tool_use',
    );
    expect(uses.map((u) => [u.name, u.summary])).toEqual([
      ['Write', 'src/hola.ts'],
      ['Bash', 'npm test'],
      ['web_search', 'vitest'],
    ]);
    const results = events.filter(
      (e): e is Extract<StreamEvent, { type: 'tool_result' }> => e.type === 'tool_result',
    );
    expect(results.map((r) => [r.toolUseId, r.isError])).toEqual([
      ['call_w', false],
      ['call_s', true],
    ]);
    expect(results[1]?.output).toContain('1 test failed');
  });

  it('skips what it does not understand, with a warning, and never throws', () => {
    const parser = new CursorStreamParser();
    expect(parser.parseLine('not json')).toEqual([]);
    expect(parser.parseLine('{"type":"mystery"}')).toEqual([]);
    expect(parser.parseLine('{"no":"type"}')).toEqual([]);
    expect(parser.parseLine('{"type":"tool_call"}')).toEqual([]);
    expect(
      parser.parseLine('{"type":"assistant","message":{"content":[{"type":"image"}]}}'),
    ).toEqual([]);
    expect(parser.parseLine('')).toEqual([]);
    expect(parser.parseLine('{"type":"thinking","text":"hm"}')).toEqual([]);
    expect(parser.warnings.map((w) => w.reason)).toEqual([
      'line is not JSON',
      'unknown type mystery',
      'line has no type',
      'tool call has an unexpected shape',
    ]);
  });

  it('a tool call seen twice is shown once, and a long output is cut', () => {
    const parser = new CursorStreamParser();
    const call = (subtype: string, result?: unknown) =>
      JSON.stringify({
        type: 'tool_call',
        subtype,
        call_id: 'c',
        tool_call: { shellToolCall: { args: { command: 'ls' }, ...(result ? { result } : {}) } },
      });
    expect(parser.parseLine(call('started')).map((e) => e.type)).toEqual(['tool_use']);
    expect(parser.parseLine(call('started'))).toEqual([]);
    const done = parser.parseLine(call('completed', { success: { stdout: 'x'.repeat(9000) } }));
    expect(done.map((e) => e.type)).toEqual(['tool_result']);
    expect(done[0]).toMatchObject({ truncated: true });
  });
});

describe('what runs for a Cursor turn', () => {
  it('asks for a headless stream, resumes the chat, and keeps a "-" message from being a flag', () => {
    expect(cursorArgs({ prompt: 'hola' })).toEqual([
      '-p',
      '--output-format',
      'stream-json',
      '--force',
      'hola',
    ]);
    expect(cursorArgs({ prompt: '-rf algo', resumeSessionId: CHAT, model: 'auto' })).toEqual([
      '-p',
      '--output-format',
      'stream-json',
      '--force',
      '--model',
      'auto',
      '--resume',
      CHAT,
      ' -rf algo',
    ]);
    expect(() => cursorArgs({ prompt: 'x', resumeSessionId: '../../etc' })).toThrow(/UUID/);
  });

  it("the process gets only what Cursor needs: never Claude's token or any pod secret", () => {
    const env = cursorEnv({
      CURSOR_API_KEY: KEY,
      PATH: '/usr/bin',
      HOME: '/home/dev',
      CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-nope',
      ANTHROPIC_API_KEY: 'sk-ant-api03-nope',
      MASTER_KEY: 'nope',
      DEVPOD_GIT_TOKEN: 'nope',
      APP_PASSWORD: 'nope',
    });
    expect(Object.keys(env).sort()).toEqual(['CURSOR_API_KEY', 'HOME', 'PATH']);
  });

  it('is sealed in bubblewrap: its project and its own folder, with network, nothing else', () => {
    const args = cursorBwrapArgs({
      projectDir: '/workspace/projects/alpha',
      home: '/home/dev',
      env: { HOME: '/home/dev', CURSOR_API_KEY: KEY },
    });
    const has = (...sequence: string[]) =>
      args.some((_, i) => sequence.every((part, k) => args[i + k] === part));
    expect(has('--bind', '/workspace/projects/alpha', '/workspace/projects/alpha')).toBe(true);
    expect(has('--tmpfs', '/home/dev')).toBe(true);
    expect(has('--bind-try', '/home/dev/.cursor', '/home/dev/.cursor')).toBe(true);
    expect(has('--chdir', '/workspace/projects/alpha')).toBe(true);
    expect(args).toContain('--clearenv');
    expect(has('--setenv', 'CURSOR_API_KEY', KEY)).toBe(true);
    // The network stays (the CLI talks to Cursor), which is the point of not using --unshare-all.
    expect(args).not.toContain('--unshare-all');
    expect(args).not.toContain('--unshare-net');
    // Nothing of the rest of the pod is mounted.
    const mounted = args.filter((a) => a.startsWith('/workspace') || a.startsWith('/home'));
    expect(new Set(mounted)).toEqual(
      new Set(['/workspace/projects/alpha', '/home/dev', '/home/dev/.cursor']),
    );
    expect(args.join(' ')).not.toContain('/workspace/data');
    expect(args.join(' ')).not.toContain('.claude');
  });
});

describe('the Cursor runner', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'devpod-cursor-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const runner = (extra: { env?: NodeJS.ProcessEnv; model?: string } = {}) =>
    createCursorRunner({
      command: [process.execPath, FAKE],
      env: { PATH: process.env['PATH'], HOME: dir, ...extra.env },
      ...(extra.model ? { model: extra.model } : {}),
      stopGraceMs: 200,
      killGraceMs: 200,
    });
  const run = async (
    prompt: string,
    options: { resumeSessionId?: string; runner?: ReturnType<typeof runner> } = {},
  ) => {
    const events: StreamEvent[] = [];
    const handle = (options.runner ?? runner()).runTurn({
      projectDir: dir,
      prompt,
      ...(options.resumeSessionId ? { resumeSessionId: options.resumeSessionId } : {}),
      onEvent: (event) => events.push(event),
    });
    return { events, outcome: await handle.done, handle };
  };
  const called = () =>
    JSON.parse(readFileSync(join(dir, '.fake-cursor.json'), 'utf8')) as {
      argv: string[];
      cwd: string;
      env: Record<string, string>;
    };

  it('completes a turn and gives back the chat id to resume', async () => {
    const { events, outcome } = await run('Explica este repo');
    expect(outcome).toMatchObject({
      status: 'completed',
      exitCode: 0,
      claudeSessionId: CHAT,
      result: { type: 'turn_result', result: 'Es una app de ejemplo.' },
    });
    expect(events.at(-1)?.type).toBe('turn_result');
    expect(called().argv.at(-1)).toBe('Explica este repo');
    expect(called().cwd).toBe(dir);
  });

  it('resumes the chat, and the key travels in the environment of the process', async () => {
    await run('sigue', {
      resumeSessionId: CHAT,
      runner: runner({
        env: { CURSOR_API_KEY: KEY, CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-nope' },
        model: 'auto',
      }),
    });
    const seen = called();
    expect(seen.argv).toEqual([
      '-p',
      '--output-format',
      'stream-json',
      '--force',
      '--model',
      'auto',
      '--resume',
      CHAT,
      'sigue',
    ]);
    expect(seen.env['CURSOR_API_KEY']).toBe(KEY);
    expect(seen.env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN');
    expect(seen.env['XDG_CONFIG_HOME']).toBe(`${dir}/.cursor/xdg/config`);
    expect(seen.env['GIT_CONFIG_GLOBAL']).toBe('/dev/null');
    // The key is not in the arguments, where `ps` would show it.
    expect(JSON.stringify(seen.argv)).not.toContain(KEY);
  });

  it('reads the key at each turn, so an admin can change it without a restart', async () => {
    const env: NodeJS.ProcessEnv = {
      PATH: process.env['PATH'],
      HOME: dir,
      CURSOR_API_KEY: 'first-key-000000',
    };
    const shared = createCursorRunner({ command: [process.execPath, FAKE], env });
    await run('uno', { runner: shared });
    expect(called().env['CURSOR_API_KEY']).toBe('first-key-000000');
    env['CURSOR_API_KEY'] = 'second-key-00000';
    await run('dos', { runner: shared });
    expect(called().env['CURSOR_API_KEY']).toBe('second-key-00000');
  });

  it('fails without a result, keeps what the CLI said, and never the key', async () => {
    const failed = await run('FAIL');
    expect(failed.outcome).toMatchObject({ status: 'failed', exitCode: 1, result: null });

    const auth = await run('AUTH', { runner: runner({ env: { CURSOR_API_KEY: KEY } }) });
    expect(auth.outcome.status).toBe('failed');
    expect(auth.outcome.stderr).toContain('invalid API key');
    expect(isCursorAuthFailure(auth.outcome)).toBe(true);
    expect(isCursorAuthFailure(failed.outcome)).toBe(false);
    expect(isCursorAuthFailure({ ...auth.outcome, status: 'completed' })).toBe(false);
  });

  it('a stream with lines it does not know still completes, with warnings kept on the server', async () => {
    const { outcome } = await run('BROKEN');
    expect(outcome.status).toBe('completed');
    expect(outcome.warnings.map((w) => w.reason)).toEqual([
      'line is not JSON',
      'unknown type mystery',
    ]);
  });

  it('stops a running turn', async () => {
    const { handle, outcome } = await (async () => {
      const events: StreamEvent[] = [];
      const handle = runner().runTurn({
        projectDir: dir,
        prompt: 'SLEEP',
        onEvent: (event) => events.push(event),
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      handle.stop();
      return { handle, outcome: await handle.done };
    })();
    expect(handle).toBeDefined();
    expect(outcome.status).toBe('stopped');
  });

  it('refuses a message too long for an argument, without starting anything', async () => {
    const { outcome } = await run('x'.repeat(CURSOR_MAX_PROMPT + 1));
    expect(outcome).toMatchObject({ status: 'failed', exitCode: null });
    expect(outcome.error).toContain('demasiado largo');
    expect(existsSync(join(dir, '.fake-cursor.json'))).toBe(false);
  });

  it('refuses a relative folder', () => {
    expect(() =>
      runner().runTurn({ projectDir: 'relative', prompt: 'x', onEvent: () => undefined }),
    ).toThrow(/absolute/);
  });

  it('says the sandbox is broken when bubblewrap cannot start, and not that the turn failed', async () => {
    const script = join(dir, 'fake-bwrap.sh');
    await import('node:fs/promises').then((fs) =>
      fs.writeFile(
        script,
        '#!/bin/sh\necho "bwrap: No permissions to create a new namespace" >&2\nexit 1\n',
        { mode: 0o755 },
      ),
    );
    const sandboxed = createCursorRunner({
      command: [process.execPath, FAKE],
      env: { PATH: process.env['PATH'], HOME: dir },
      sandbox: { bwrap: script, home: dir },
    });
    const { outcome } = await run('hola', { runner: sandboxed });
    expect(outcome.status).toBe('sandbox_unavailable');
  });
});

describe('the Cursor API key', () => {
  let db: Database;
  let vault: Vault;
  beforeEach(() => {
    db = new BetterSqlite3(':memory:');
    migrate(db);
    vault = new Vault(randomBytes(32));
  });
  afterEach(() => db.close());

  it('is kept encrypted, wins over the variable and can be forgotten', () => {
    const env: NodeJS.ProcessEnv = { CURSOR_API_KEY: 'from-the-variable-000' };
    const auth = createCursorAuth({ db, vault, env });
    expect(auth.info()).toEqual({ source: 'environment' });
    auth.save(KEY);
    expect(env['CURSOR_API_KEY']).toBe(KEY);
    expect(auth.info()).toEqual({ source: 'saved' });
    const stored = (db.prepare('SELECT value FROM app_settings').all() as { value: string }[])
      .map((r) => r.value)
      .join('');
    expect(stored).not.toContain(KEY);

    const restarted: NodeJS.ProcessEnv = { CURSOR_API_KEY: 'from-the-variable-000' };
    createCursorAuth({ db, vault, env: restarted }).load();
    expect(restarted['CURSOR_API_KEY']).toBe(KEY);

    auth.clear();
    expect(env['CURSOR_API_KEY']).toBe('from-the-variable-000');
    const bare: NodeJS.ProcessEnv = {};
    const none = createCursorAuth({ db, vault, env: bare });
    none.save(KEY);
    none.clear();
    expect('CURSOR_API_KEY' in bare).toBe(false);
    expect(none.info()).toEqual({ source: 'none' });
  });

  it('refuses what cannot be a key, and ignores one it cannot decrypt', () => {
    const auth = createCursorAuth({ db, vault, env: {} });
    expect(() => auth.save('short')).toThrow();
    expect(() => auth.save('has spaces in it')).toThrow();
    auth.save(KEY);
    const other = createCursorAuth({
      db,
      vault: new Vault(randomBytes(32)),
      env: { CURSOR_API_KEY: 'variable-key-0000' },
    });
    other.load();
    expect(other.info()).toEqual({ source: 'environment' });
  });

  it('tries the key with the CLI, and only as a hint', async () => {
    // An executable that stands in for `cursor-agent`: the check runs it with `status`.
    const dir = mkdtempSync(join(tmpdir(), 'devpod-cursor-bin-'));
    const bin = join(dir, 'cursor-agent');
    writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 });
    const env = { PATH: process.env['PATH'] };
    try {
      expect(await checkCursorKey(bin, KEY, env, 5_000)).toBe('ok');
      expect(await checkCursorKey(bin, 'some-other-key-123', env, 5_000)).toBe('failed');
      expect(createCursorInstalledCheck(bin)()).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(await checkCursorKey('/nonexistent/cursor-agent', KEY)).toBe('unavailable');
  });

  it('knows whether the program is in the pod', () => {
    expect(createCursorInstalledCheck(process.execPath)()).toBe(true);
    expect(createCursorInstalledCheck('/nonexistent/cursor-agent')()).toBe(false);
  });
});

describe('Cursor routes and conversations', () => {
  let root: string;
  let db: Database;
  let sessions: SessionService;
  let claudeCalls: string[];

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'devpod-cursor-sessions-'));
    db = new BetterSqlite3(':memory:');
    db.pragma('foreign_keys = ON');
    migrate(db);
    claudeCalls = [];
    db.prepare(
      "INSERT INTO projects (id, slug, name, repo_url, status) VALUES ('p1','alpha','alpha','u','ready')",
    ).run();
    mkdirSync(join(root, 'alpha'), { recursive: true });
  });
  afterEach(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });

  const build = (withCursor: boolean) => {
    const claude = createRunner({
      command: [process.execPath, FAKE_CLAUDE],
      env: { PATH: process.env['PATH'] },
    });
    const original = claude.runTurn.bind(claude);
    claude.runTurn = (options) => {
      claudeCalls.push(options.prompt);
      return original(options);
    };
    sessions = createSessionService({
      db,
      paths: createProjectPaths(root),
      runner: claude,
      ...(withCursor
        ? {
            cursorRunner: createCursorRunner({
              command: [process.execPath, FAKE],
              env: { PATH: process.env['PATH'], CURSOR_API_KEY: KEY },
            }),
          }
        : {}),
      queue: new TurnQueue(),
    });
    return sessions;
  };

  it("conversations are Claude's unless Cursor is asked for, and old ones stay Claude's", () => {
    const service = build(true);
    expect(service.create('p1', 'a').provider).toBe('claude');
    expect(service.create('p1', 'b', 'cursor').provider).toBe('cursor');
    expect(
      service
        .listForProject('p1')
        .map((s) => s.provider)
        .sort(),
    ).toEqual(['claude', 'cursor']);
    // A row from before the column existed reads as Claude.
    db.prepare("INSERT INTO sessions (id, project_id) VALUES ('old', 'p1')").run();
    expect(service.get('old')?.provider).toBe('claude');
    expect(sessionDtoSchema.safeParse(service.get('old')).success).toBe(true);
  });

  it('cannot create a Cursor conversation where Cursor is not set up', () => {
    const service = build(false);
    expect(() => service.create('p1', 'x', 'cursor')).toThrow(
      expect.objectContaining({ code: 'provider_unavailable' }),
    );
    expect(service.listForProject('p1')).toEqual([]);
  });

  it('a Cursor turn runs on Cursor, saves its chat id and never touches Claude', async () => {
    const service = build(true);
    const session = service.create('p1', 'c', 'cursor');
    const { done } = service.send(session.id, 'Explica este repo');
    const outcome = await done;
    expect(outcome.status).toBe('completed');
    expect(claudeCalls).toEqual([]);
    expect(service.get(session.id)?.claudeSessionId).toBe(CHAT);
    const kinds = service.messages(session.id).map((m) => `${m.role}:${m.content.kind}`);
    expect(kinds).toContain('assistant:text');
    expect(kinds).toContain('tool:tool');
    expect(kinds).toContain('system:turn_end');

    // The next message resumes that chat.
    await service.send(session.id, 'sigue').done;
    expect(
      (
        JSON.parse(readFileSync(join(root, 'alpha', '.fake-cursor.json'), 'utf8')) as {
          argv: string[];
        }
      ).argv,
    ).toContain(CHAT);
  });

  it('a Claude conversation is not changed by Cursor being there', async () => {
    const service = build(true);
    const session = service.create('p1', 'claude');
    const outcome = await service.send(session.id, 'hola').done;
    expect(outcome.status).toBe('completed');
    expect(claudeCalls).toEqual(['hola']);
    expect(existsSync(join(root, 'alpha', '.fake-cursor.json'))).toBe(false);
  });

  it('a rejected key says so in the chat, and a lost chat starts a new one', async () => {
    const service = build(true);
    const session = service.create('p1', 'c', 'cursor');
    await service.send(session.id, 'AUTH').done;
    const notices = service
      .messages(session.id)
      .flatMap((m) => (m.content.kind === 'notice' ? [m.content] : []));
    expect(notices.map((n) => n.code)).toContain('auth_failed');
    expect(notices.find((n) => n.code === 'auth_failed')?.message).toContain('API key');

    const lost = service.create('p1', 'lost', 'cursor');
    db.prepare('UPDATE sessions SET claude_session_id = ? WHERE id = ?').run(CHAT, lost.id);
    await service.send(lost.id, 'NOCHAT').done;
    expect(
      service
        .messages(lost.id)
        .flatMap((m) => (m.content.kind === 'notice' ? [m.content.code] : [])),
    ).toContain('conversation_reset');
  });

  it('the API creates a Cursor conversation, and says when it cannot', async () => {
    const withCursor = build(true);
    const app = buildApp({ auth: openAccess, projects: {} as never, sessions: withCursor });
    const created = await app.inject({
      method: 'POST',
      url: '/api/projects/p1/sessions',
      payload: { provider: 'cursor' },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().provider).toBe('cursor');
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/projects/p1/sessions',
          payload: { provider: 'gpt' },
        })
      ).statusCode,
    ).toBe(400);
    await app.close();

    const without = buildApp({ auth: openAccess, projects: {} as never, sessions: build(false) });
    const refused = await without.inject({
      method: 'POST',
      url: '/api/projects/p1/sessions',
      payload: { provider: 'cursor' },
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toBe('provider_unavailable');
    await without.close();
  });

  it('the key routes check it, never show it, and the status lists the providers', async () => {
    const vault = new Vault(randomBytes(32));
    const env: NodeJS.ProcessEnv = {};
    const auth = createCursorAuth({ db, vault, env });
    let installed = true;
    const app = buildApp({
      auth: openAccess,
      projects: {} as never,
      status: {
        providers: () => [
          { id: 'claude', label: 'Claude', installed: true, configured: true },
          { id: 'cursor', label: 'Cursor', installed, configured: auth.info().source !== 'none' },
        ],
      },
      cursor: {
        auth,
        login: {
          state: () => ({ status: 'idle' as const }),
          start: () => ({ status: 'idle' as const }),
          cancel: () => ({ status: 'idle' as const }),
          signOut: async () => undefined,
        },
        installed: () => installed,
        check: async (key) => (key === KEY ? 'ok' : 'failed'),
      },
    });
    expect(cursorSessionSchema.parse((await app.inject('/api/cursor/session')).json())).toEqual({
      installed: true,
      key: { source: 'none' },
      signedIn: false,
      login: { status: 'idle' },
    });
    const before = appStatusSchema.parse((await app.inject('/api/status')).json());
    expect(before.providers?.map((p) => [p.id, p.configured])).toEqual([
      ['claude', true],
      ['cursor', false],
    ]);

    for (const key of ['', 'short', 'has a space inside']) {
      const bad = await app.inject({ method: 'PUT', url: '/api/cursor/key', payload: { key } });
      expect(bad.statusCode, key).toBe(400);
      expect(bad.json()).toMatchObject({ error: 'invalid_key', field: 'key' });
    }
    const saved = await app.inject({
      method: 'PUT',
      url: '/api/cursor/key',
      payload: { key: KEY },
    });
    expect(saved.statusCode).toBe(200);
    expect(cursorCheckSchema.parse(saved.json())).toEqual({
      session: {
        installed: true,
        key: { source: 'saved' },
        signedIn: false,
        login: { status: 'idle' },
      },
      check: 'ok',
    });
    expect(saved.body).not.toContain(KEY);
    expect(env['CURSOR_API_KEY']).toBe(KEY);

    // A doubtful answer from the CLI is a warning: the key is still kept.
    const odd = await app.inject({
      method: 'PUT',
      url: '/api/cursor/key',
      payload: { key: 'another-key-123456' },
    });
    expect(odd.json().check).toBe('failed');
    expect(auth.info().source).toBe('saved');

    installed = false;
    const after = appStatusSchema.parse((await app.inject('/api/status')).json());
    expect(after.providers?.find((p) => p.id === 'cursor')).toMatchObject({
      installed: false,
      configured: true,
    });
    const cleared = await app.inject({ method: 'DELETE', url: '/api/cursor/key' });
    expect(cleared.json().key.source).toBe('none');
    await app.close();
  });
});
