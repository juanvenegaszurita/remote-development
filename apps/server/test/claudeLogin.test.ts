import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import BetterSqlite3, { type Database } from 'better-sqlite3';
import { appStatusSchema, claudeSessionSchema, type ClaudeLoginState } from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createClaudeAuth, TOKEN_ENV } from '../src/claude/auth.js';
import {
  createClaudeLogin,
  LoginError,
  plainText,
  type ClaudeLogin,
  type ClaudeLoginOptions,
} from '../src/claude/login.js';
import { Vault } from '../src/credentials/vault.js';
import { migrate } from '../src/db/migrate.js';
import { openAccess } from './helpers/auth.js';

const FAKE = fileURLToPath(new URL('./fixtures/fake-setup-token.mjs', import.meta.url));
const HELPER = fileURLToPath(new URL('../../../deploy/claude-pty.py', import.meta.url));
const TOKEN = `sk-ant-oat01-${'Ab3_-'.repeat(12)}`;
const LINK = 'https://claude.ai/oauth/authorize?Il_AVu-qwgWLs4UUyn3GL2pIxPajc9PDo4koikKwrCszo';
const CODE = 'good-code#state123';
const hasPython = (() => {
  try {
    execFileSync('python3', ['-c', 'import pty'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

let tmp: string;
let db: Database;
let vault: Vault;
let login: ClaudeLogin | undefined;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'devpod-claude-'));
  db = new BetterSqlite3(':memory:');
  migrate(db);
  vault = new Vault(randomBytes(32));
});
afterEach(() => {
  login?.cancel();
  login = undefined;
  db.close();
  rmSync(tmp, { recursive: true, force: true });
});

const until = async (
  flow: ClaudeLogin,
  status: ClaudeLoginState['status'],
  ms = 8000,
): Promise<ClaudeLoginState> => {
  const end = Date.now() + ms;
  while (flow.state().status !== status) {
    if (Date.now() > end) throw new Error(`still ${JSON.stringify(flow.state())}, not ${status}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return flow.state();
};

function flowOf(
  mode: string,
  extra: Partial<ClaudeLoginOptions> = {},
  tokens: string[] = [],
): ClaudeLogin {
  login = createClaudeLogin({
    command: [process.execPath, FAKE, mode],
    onToken: (token) => {
      tokens.push(token);
      return { expiresAt: '2027-12-18' };
    },
    ...extra,
  });
  return login;
}

describe('plainText', () => {
  it('turns cursor moves into spaces and drops colors and hyperlinks', () => {
    const raw =
      '\x1b[2GPaste\x1b[8Gcode\x1b]8;id=1;https://x.test/a\x07\x1b[38;5;246mlink\x1b[39m\x1b]8;;\x07\r\n';
    expect(plainText(raw)).toBe(' Paste codelink\n');
  });
});

describe('sign in with Claude (F19)', () => {
  it('gives the link, takes the code and keeps the token the CLI printed', async () => {
    const tokens: string[] = [];
    const flow = flowOf('ok', {}, tokens);
    expect(flow.state()).toEqual({ status: 'idle' });
    expect(flow.start()).toEqual({ status: 'starting' });
    expect(await until(flow, 'awaiting_code')).toEqual({ status: 'awaiting_code', url: LINK });

    expect(flow.submit(CODE)).toEqual({ status: 'verifying' });
    const done = await until(flow, 'done');
    expect(done).toEqual({ status: 'done', expiresAt: '2027-12-18' });
    // The token was printed in two writes and read whole; it is nowhere in the state.
    expect(tokens).toEqual([TOKEN]);
    expect(JSON.stringify(flow.state())).not.toContain('sk-ant');
  });

  it('refuses a code nobody is waiting for, a code that is not a code, and a second start', async () => {
    const flow = flowOf('ok');
    expect(() => flow.submit(CODE)).toThrow(LoginError);
    flow.start();
    expect(() => flow.start()).toThrow(expect.objectContaining({ code: 'login_in_progress' }));
    await until(flow, 'awaiting_code');
    // Anything that could type more than the code into the terminal is refused.
    for (const bad of ['abc\rdef12345', 'two words here', '', 'short', 'a;b|c`d$(e)f']) {
      expect(() => flow.submit(bad), JSON.stringify(bad)).toThrow(
        expect.objectContaining({ code: 'invalid_code' }),
      );
    }
    expect(flow.state().status).toBe('awaiting_code');
  });

  it('fails without a token when Claude refuses the code', async () => {
    const tokens: string[] = [];
    const flow = flowOf('bad', {}, tokens);
    flow.start();
    await until(flow, 'awaiting_code');
    flow.submit(CODE);
    const failed = await until(flow, 'failed');
    expect(failed).toMatchObject({ status: 'failed' });
    expect('error' in failed && failed.error).toContain('no aceptó el código');
    expect(tokens).toEqual([]);
    // It can be tried again.
    flow.start();
    expect(flow.state().status).toBe('starting');
  });

  it('fails when the CLI ends without printing a token', async () => {
    const tokens: string[] = [];
    const flow = flowOf('notoken', {}, tokens);
    flow.start();
    await until(flow, 'awaiting_code');
    flow.submit(CODE);
    await until(flow, 'failed');
    expect(tokens).toEqual([]);
  });

  it('cancel stops the CLI and a new sign-in can start', async () => {
    const flow = flowOf('ok');
    flow.start();
    await until(flow, 'awaiting_code');
    expect(flow.cancel()).toEqual({ status: 'idle' });
    // The old process takes a moment to go.
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        flow.start();
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
    expect(flow.state().status).toBe('starting');
    await until(flow, 'awaiting_code');
  });

  it('gives up when the link never comes, and when the code gets no answer', async () => {
    const silent = flowOf('silent', { timeoutMs: 150 });
    silent.start();
    const timedOut = await until(silent, 'failed');
    expect('error' in timedOut && timedOut.error).toContain('tiempo');

    const hang = flowOf('hang', { verifyTimeoutMs: 150 });
    hang.start();
    await until(hang, 'awaiting_code');
    hang.submit(CODE);
    const noAnswer = await until(hang, 'failed');
    expect('error' in noAnswer && noAnswer.error).toContain('no respondió');
  });

  it("never offers a link that is not Claude's", async () => {
    const flow = flowOf('evil', { timeoutMs: 400 });
    flow.start();
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(flow.state()).toEqual({ status: 'starting' });
  });

  it('says so when the program cannot run', async () => {
    login = createClaudeLogin({
      command: ['/nonexistent/claude-pty'],
      onToken: () => ({ expiresAt: '2027-01-01' }),
    });
    login.start();
    const failed = await until(login, 'failed');
    expect('error' in failed && failed.error).toContain('python3');
  });

  it("runs the CLI without the pod's token, API key or secrets", async () => {
    const file = join(tmp, 'env.json');
    const flow = flowOf('ok', {
      command: [process.execPath, FAKE, 'ok', file],
      env: {
        PATH: process.env['PATH'],
        HOME: tmp,
        [TOKEN_ENV]: 'sk-ant-oat01-POD_TOKEN_SHOULD_NOT_PASS',
        ANTHROPIC_API_KEY: 'sk-ant-api03-nope',
        MASTER_KEY: 'x'.repeat(43),
        DEVPOD_GIT_TOKEN: 'ghp_nope',
      },
    });
    flow.start();
    await until(flow, 'awaiting_code');
    const env = JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>;
    expect(Object.keys(env)).not.toEqual(
      expect.arrayContaining([TOKEN_ENV, 'ANTHROPIC_API_KEY', 'MASTER_KEY', 'DEVPOD_GIT_TOKEN']),
    );
    for (const name of [TOKEN_ENV, 'ANTHROPIC_API_KEY', 'MASTER_KEY', 'DEVPOD_GIT_TOKEN']) {
      expect(env).not.toHaveProperty(name);
    }
    expect(env['HOME']).toBe(tmp);
    expect(env['TERM']).toBe('xterm-256color');
  });

  it.skipIf(!hasPython)('works through the pseudo-terminal helper of the image', async () => {
    const tokens: string[] = [];
    const flow = flowOf(
      'ok',
      {
        command: ['python3', HELPER, process.execPath, FAKE, 'ok'],
      },
      tokens,
    );
    flow.start();
    expect(await until(flow, 'awaiting_code')).toEqual({ status: 'awaiting_code', url: LINK });
    flow.submit(CODE);
    await until(flow, 'done');
    // The terminal echoes the typed code; the token is still the one printed.
    expect(tokens).toEqual([TOKEN]);
  });

  it.skipIf(!hasPython)('the helper passes the exit status and stops on SIGTERM', () => {
    const run = (args: string[]) => {
      try {
        execFileSync('python3', [HELPER, ...args], { stdio: 'ignore' });
        return 0;
      } catch (error) {
        return (error as { status: number }).status;
      }
    };
    expect(run(['sh', '-c', 'exit 0'])).toBe(0);
    expect(run(['sh', '-c', 'exit 3'])).toBe(3);
    expect(run(['/nonexistent/program'])).toBe(127);
    expect(run([])).toBe(2);
  });
});

describe('the token saved by a sign-in', () => {
  const env = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({ PATH: '/bin', ...extra });
  const now = () => new Date('2026-12-18T10:00:00Z');

  it('is kept encrypted, applied to the environment and wins over the variable', () => {
    const e = env({ [TOKEN_ENV]: 'sk-ant-oat01-FROM_THE_POD_VARIABLE_0000' });
    const auth = createClaudeAuth({ db, vault, env: e, environmentExpiresAt: '2027-03-01', now });
    expect(auth.info()).toEqual({ source: 'environment', expiresAt: '2027-03-01' });

    expect(auth.save(TOKEN)).toEqual({ expiresAt: '2027-12-18' });
    expect(e[TOKEN_ENV]).toBe(TOKEN);
    expect(auth.info()).toEqual({ source: 'login', expiresAt: '2027-12-18' });
    const stored = (db.prepare('SELECT value FROM app_settings').all() as { value: string }[])
      .map((row) => row.value)
      .join('\n');
    expect(stored).not.toContain('Ab3_-');

    // After a restart the saved token is applied again.
    const restarted = env({ [TOKEN_ENV]: 'sk-ant-oat01-FROM_THE_POD_VARIABLE_0000' });
    createClaudeAuth({ db, vault, env: restarted, now }).load();
    expect(restarted[TOKEN_ENV]).toBe(TOKEN);

    // Forgetting it brings the variable back.
    auth.clear();
    expect(e[TOKEN_ENV]).toBe('sk-ant-oat01-FROM_THE_POD_VARIABLE_0000');
    expect(auth.info().source).toBe('environment');
  });

  it('without a variable, forgetting leaves no token at all', () => {
    const e = env();
    const auth = createClaudeAuth({ db, vault, env: e, now });
    expect(auth.info()).toEqual({ source: 'none', expiresAt: undefined });
    auth.save(TOKEN);
    auth.clear();
    expect(TOKEN_ENV in e).toBe(false);
    expect(auth.info().source).toBe('none');
  });

  it('refuses what is not an OAuth token, and ignores one it cannot decrypt', () => {
    const e = env({ [TOKEN_ENV]: 'sk-ant-oat01-FROM_THE_POD_VARIABLE_0000' });
    const auth = createClaudeAuth({ db, vault, env: e, now });
    expect(() => auth.save('hello')).toThrow();
    expect(() => auth.save('sk-ant-api03-an-api-key-is-not-welcome')).toThrow();
    auth.save(TOKEN);
    // Another MASTER_KEY cannot read it: the pod's variable is used instead of failing.
    const other = env({ [TOKEN_ENV]: 'sk-ant-oat01-FROM_THE_POD_VARIABLE_0000' });
    const lost = createClaudeAuth({ db, vault: new Vault(randomBytes(32)), env: other, now });
    lost.load();
    expect(other[TOKEN_ENV]).toBe('sk-ant-oat01-FROM_THE_POD_VARIABLE_0000');
    expect(lost.info().source).toBe('environment');
  });
});

describe('routes', () => {
  /** A login that only records what it is asked, to see the routes alone. */
  function fakeLogin(): ClaudeLogin & { calls: string[]; set(state: ClaudeLoginState): void } {
    let state: ClaudeLoginState = { status: 'idle' };
    const calls: string[] = [];
    return {
      calls,
      set: (next) => {
        state = next;
      },
      state: () => state,
      start() {
        calls.push('start');
        if (state.status === 'starting') throw new LoginError('login_in_progress', 'busy');
        state = { status: 'starting' };
        return state;
      },
      submit(code) {
        calls.push(`submit:${code}`);
        if (state.status !== 'awaiting_code') throw new LoginError('not_waiting_for_code', 'no');
        state = { status: 'verifying' };
        return state;
      },
      cancel() {
        calls.push('cancel');
        state = { status: 'idle' };
        return state;
      },
    };
  }

  function appWith(login: ClaudeLogin) {
    const env = env0();
    const auth = createClaudeAuth({
      db,
      vault,
      env,
      environmentExpiresAt: '2027-03-01',
      now: () => new Date('2026-12-18T10:00:00Z'),
    });
    const app = buildApp({
      auth: openAccess,
      projects: {} as never,
      claude: { login, auth },
      status: {
        claudeTokenExpiresAt: () => auth.info().expiresAt,
        claudeTokenSource: () => auth.info().source,
        now: () => new Date('2026-12-18T10:00:00Z'),
      },
    });
    return { app, auth, env };
  }
  const env0 = (): NodeJS.ProcessEnv => ({
    [TOKEN_ENV]: 'sk-ant-oat01-FROM_THE_POD_VARIABLE_0000',
  });

  it('walks the sign-in and never shows the token', async () => {
    const login = fakeLogin();
    const { app, auth } = appWith(login);
    const get = async () =>
      claudeSessionSchema.parse((await app.inject('/api/claude/session')).json());
    expect(await get()).toEqual({
      token: { source: 'environment', expiresAt: '2027-03-01' },
      login: { status: 'idle' },
    });

    const started = await app.inject({ method: 'POST', url: '/api/claude/login' });
    expect(started.statusCode).toBe(202);
    expect((await app.inject({ method: 'POST', url: '/api/claude/login' })).statusCode).toBe(409);

    // A code before the link, and a code that is not one.
    const early = await app.inject({
      method: 'POST',
      url: '/api/claude/login/code',
      payload: { code: CODE },
    });
    expect(early.statusCode).toBe(409);
    login.set({ status: 'awaiting_code', url: LINK });
    for (const payload of [{ code: 'two words' }, { code: 'a\r\nb' }, {}, { code: 12345678 }]) {
      const bad = await app.inject({ method: 'POST', url: '/api/claude/login/code', payload });
      expect(bad.statusCode, JSON.stringify(payload)).toBe(400);
      expect(bad.json()).toMatchObject({ error: 'invalid_code', field: 'code' });
    }
    const sent = await app.inject({
      method: 'POST',
      url: '/api/claude/login/code',
      payload: { code: `  ${CODE}  ` },
    });
    expect(sent.statusCode).toBe(200);
    expect(login.calls).toContain(`submit:${CODE}`);
    expect(sent.json().login).toEqual({ status: 'verifying' });

    auth.save(TOKEN);
    login.set({ status: 'done', expiresAt: '2027-12-18' });
    const done = await app.inject('/api/claude/session');
    expect(done.body).not.toContain('sk-ant');
    expect((await get()).token).toEqual({ source: 'login', expiresAt: '2027-12-18' });

    const status = appStatusSchema.parse((await app.inject('/api/status')).json());
    expect(status.claudeToken).toEqual({ expiresAt: '2027-12-18', daysLeft: 365, source: 'login' });

    expect((await app.inject({ method: 'DELETE', url: '/api/claude/login' })).statusCode).toBe(200);
    const forgotten = await app.inject({ method: 'DELETE', url: '/api/claude/token' });
    expect(forgotten.json().token).toEqual({ source: 'environment', expiresAt: '2027-03-01' });
    await app.close();
  });

  it('does not forget the token while a code is being checked', async () => {
    const login = fakeLogin();
    const { app } = appWith(login);
    login.set({ status: 'verifying' });
    expect((await app.inject({ method: 'DELETE', url: '/api/claude/token' })).statusCode).toBe(409);
    await app.close();
  });
});
