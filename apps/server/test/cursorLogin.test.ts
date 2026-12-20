import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3, { type Database } from 'better-sqlite3';
import { cursorSessionSchema, type CursorLoginState, type CursorSession } from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { createCursorAuth } from '../src/cursor/auth.js';
import { createCursorLogin, type CursorLogin } from '../src/cursor/login.js';
import { Vault } from '../src/credentials/vault.js';
import { migrate } from '../src/db/migrate.js';
import { openAccess } from './helpers/auth.js';

const FAKE = join(import.meta.dirname, 'helpers', 'fake-cursor-login.mjs');
const HELPER = join(import.meta.dirname, '..', '..', '..', 'deploy', 'claude-pty.py');
const LINK = 'https://cursor.com/loginDeepControl?challenge=abc123_-XYZ&uuid=0b6e5c1e&mode=login';
const hasPython = (() => {
  try {
    execFileSync('python3', ['-c', 'import pty'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

let tmp: string;
let approval: string;
let login: CursorLogin | undefined;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'devpod-cursor-login-'));
  approval = join(tmp, 'approved');
});
afterEach(() => {
  login?.cancel();
  login = undefined;
  rmSync(tmp, { recursive: true, force: true });
});

const approve = () => writeFileSync(approval, 'yes');
const until = async (
  flow: CursorLogin,
  status: CursorLoginState['status'],
  ms = 8000,
): Promise<CursorLoginState> => {
  const end = Date.now() + ms;
  while (flow.state().status !== status) {
    if (Date.now() > end) throw new Error(`still ${JSON.stringify(flow.state())}, not ${status}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return flow.state();
};

function flowOf(
  mode: string,
  extra: Partial<Parameters<typeof createCursorLogin>[0]> = {},
  events: string[] = [],
): CursorLogin {
  login = createCursorLogin({
    command: [process.execPath, FAKE, mode, approval],
    logoutCommand: [process.execPath, FAKE, 'logout', approval],
    home: tmp,
    installed: () => true,
    onSignedIn: () => events.push('in'),
    onSignedOut: () => events.push('out'),
    ...extra,
  });
  return login;
}

describe('sign in to Cursor with the account (F23)', () => {
  it('gives the link, waits for the approval in the browser and ends by itself', async () => {
    const events: string[] = [];
    const flow = flowOf('ok', {}, events);
    expect(flow.state()).toEqual({ status: 'idle' });
    expect(flow.start()).toEqual({ status: 'starting' });
    expect(await until(flow, 'awaiting_approval')).toEqual({
      status: 'awaiting_approval',
      url: LINK,
    });
    // Nothing is marked until the CLI itself says it ended well.
    expect(events).toEqual([]);

    approve();
    expect(await until(flow, 'done')).toEqual({ status: 'done' });
    expect(events).toEqual(['in']);
    // What the CLI printed is not kept, nor does the state carry anything but the link.
    expect(JSON.stringify(flow.state())).not.toContain('Logged in');
  });

  it('a CLI that ends well without a link means the account was signed in already', async () => {
    const events: string[] = [];
    const flow = flowOf('already', {}, events);
    flow.start();
    expect(await until(flow, 'done')).toEqual({ status: 'done' });
    expect(events).toEqual(['in']);
  });

  it('fails, and marks nothing, when Cursor does not finish the sign-in', async () => {
    const events: string[] = [];
    const flow = flowOf('deny', {}, events);
    flow.start();
    await until(flow, 'awaiting_approval');
    approve();
    const failed = await until(flow, 'failed');
    expect('error' in failed && failed.error).toContain('no terminó');
    expect(events).toEqual([]);
    // It can be tried again.
    flow.start();
    expect(flow.state().status).toBe('starting');
  });

  it('one at a time, and only where Cursor is installed', () => {
    const flow = flowOf('ok');
    flow.start();
    expect(() => flow.start()).toThrow(expect.objectContaining({ code: 'login_in_progress' }));
    flow.cancel();
    const missing = flowOf('ok', { installed: () => false });
    expect(() => missing.start()).toThrow(expect.objectContaining({ code: 'not_installed' }));
    expect(missing.state()).toEqual({ status: 'idle' });
  });

  it('cancel stops the CLI and a new sign-in can start', async () => {
    const events: string[] = [];
    const flow = flowOf('ok', {}, events);
    flow.start();
    await until(flow, 'awaiting_approval');
    expect(flow.cancel()).toEqual({ status: 'idle' });
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        flow.start();
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
    await until(flow, 'awaiting_approval');
    expect(events).toEqual([]);
  });

  it("never offers a link that is not Cursor's, and gives up when none comes", async () => {
    const evil = flowOf('evil', { timeoutMs: 400 });
    evil.start();
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(evil.state()).toEqual({ status: 'starting' });
    const timedOut = await until(evil, 'failed');
    expect('error' in timedOut && timedOut.error).toContain('tiempo');

    const silent = flowOf('silent', { timeoutMs: 150 });
    silent.start();
    expect((await until(silent, 'failed')).status).toBe('failed');
  });

  it('says so when the program cannot run', async () => {
    login = createCursorLogin({
      command: ['/nonexistent/cursor-agent'],
      logoutCommand: [],
      home: tmp,
      installed: () => true,
      onSignedIn: () => undefined,
      onSignedOut: () => undefined,
    });
    login.start();
    const failed = await until(login, 'failed');
    expect('error' in failed && failed.error).toContain('cursor-agent');
  });

  it('runs the CLI where the turns look, and without an API key or any secret of the pod', async () => {
    const file = join(tmp, 'env.json');
    const flow = flowOf('ok', {
      command: [process.execPath, FAKE, 'ok', approval, file],
      env: {
        PATH: process.env['PATH'],
        HOME: tmp,
        CURSOR_API_KEY: 'key-that-must-not-reach-the-login',
        CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-nope',
        ANTHROPIC_API_KEY: 'sk-ant-api03-nope',
        MASTER_KEY: 'x'.repeat(43),
      },
    });
    flow.start();
    await until(flow, 'awaiting_approval');
    const env = JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>;
    for (const name of [
      'CURSOR_API_KEY',
      'CLAUDE_CODE_OAUTH_TOKEN',
      'ANTHROPIC_API_KEY',
      'MASTER_KEY',
    ]) {
      expect(env, name).not.toHaveProperty(name);
    }
    // The same folders a turn uses, so the sign-in is found by the turns.
    expect(env['XDG_CONFIG_HOME']).toBe(`${tmp}/.cursor/xdg/config`);
    expect(env['XDG_DATA_HOME']).toBe(`${tmp}/.cursor/xdg/data`);
    expect(env['NO_OPEN_BROWSER']).toBe('1');
    expect(env['TERM']).toBe('xterm-256color');
  });

  it.skipIf(!hasPython)('works through the pseudo-terminal helper of the image', async () => {
    const events: string[] = [];
    const flow = flowOf(
      'ok',
      { command: ['python3', HELPER, process.execPath, FAKE, 'ok', approval] },
      events,
    );
    flow.start();
    expect(await until(flow, 'awaiting_approval')).toEqual({
      status: 'awaiting_approval',
      url: LINK,
    });
    approve();
    await until(flow, 'done');
    expect(events).toEqual(['in']);
  });

  it("signing out runs the CLI's logout and forgets the sign-in even if the CLI fails", async () => {
    const events: string[] = [];
    await flowOf('ok', {}, events).signOut();
    expect(events).toEqual(['out']);

    const broken: string[] = [];
    await flowOf(
      'ok',
      { logoutCommand: ['/nonexistent/cursor-agent', 'logout'], onError: () => undefined },
      broken,
    ).signOut();
    expect(broken).toEqual(['out']);
    await flowOf('ok', { logoutCommand: [] }, broken).signOut();
    expect(broken).toEqual(['out', 'out']);
  });
});

describe('the sign-in of the account in the store and the routes', () => {
  let db: Database;
  let vault: Vault;
  beforeEach(() => {
    db = new BetterSqlite3(':memory:');
    migrate(db);
    vault = new Vault(randomBytes(32));
  });
  afterEach(() => db.close());

  it('counts as a way to run a turn, next to the API key, and is remembered across restarts', () => {
    const auth = createCursorAuth({ db, vault, env: {} });
    expect([auth.signedIn(), auth.configured()]).toEqual([false, false]);
    auth.markSignedIn();
    expect([auth.signedIn(), auth.configured()]).toEqual([true, true]);
    expect(createCursorAuth({ db, vault, env: {} }).signedIn()).toBe(true);
    auth.markSignedOut();
    expect(auth.configured()).toBe(false);

    // A key alone is enough too, and signing out does not touch it.
    auth.save('good-key-0123456789');
    auth.markSignedIn();
    auth.markSignedOut();
    expect(auth.configured()).toBe(true);
    expect(auth.info().source).toBe('saved');
  });

  function appWith(flow: CursorLogin) {
    const auth = createCursorAuth({ db, vault, env: {} });
    const changed = vi.fn();
    const app = buildApp({
      auth: openAccess,
      projects: {} as never,
      cursor: {
        auth,
        login: flow,
        installed: () => true,
        check: async () => 'ok',
        onChanged: changed,
      },
    });
    return { app, auth, changed };
  }

  /** A sign-in that only records what it is asked, to see the routes alone. */
  function fakeFlow(): CursorLogin & { set(state: CursorLoginState): void; calls: string[] } {
    let state: CursorLoginState = { status: 'idle' };
    const calls: string[] = [];
    return {
      calls,
      set: (next) => {
        state = next;
      },
      state: () => state,
      start() {
        calls.push('start');
        if (state.status === 'starting') {
          throw Object.assign(new Error('busy'), {
            name: 'CursorLoginError',
            code: 'login_in_progress',
          });
        }
        state = { status: 'starting' };
        return state;
      },
      cancel() {
        calls.push('cancel');
        state = { status: 'idle' };
        return state;
      },
      async signOut() {
        calls.push('signOut');
      },
    };
  }

  it('walks the sign-in and shows only the state and the link', async () => {
    const flow = createCursorLogin({
      command: [process.execPath, FAKE, 'ok', approval],
      logoutCommand: [process.execPath, FAKE, 'logout', approval],
      home: tmp,
      installed: () => true,
      onSignedIn: () => auth.markSignedIn(),
      onSignedOut: () => auth.markSignedOut(),
    });
    login = flow;
    const { app, auth, changed } = appWith(flow);
    const get = async (): Promise<CursorSession> =>
      cursorSessionSchema.parse((await app.inject('/api/cursor/session')).json());
    expect(await get()).toEqual({
      installed: true,
      key: { source: 'none' },
      signedIn: false,
      login: { status: 'idle' },
    });

    const started = await app.inject({ method: 'POST', url: '/api/cursor/login' });
    expect(started.statusCode).toBe(202);
    expect((await app.inject({ method: 'POST', url: '/api/cursor/login' })).statusCode).toBe(409);
    await until(flow, 'awaiting_approval');
    expect((await get()).login).toEqual({ status: 'awaiting_approval', url: LINK });
    // A sign-in running cannot be signed out of.
    expect((await app.inject({ method: 'DELETE', url: '/api/cursor/account' })).statusCode).toBe(
      409,
    );

    approve();
    await until(flow, 'done');
    expect(await get()).toMatchObject({ signedIn: true, login: { status: 'done' } });

    const out = await app.inject({ method: 'DELETE', url: '/api/cursor/account' });
    expect(out.statusCode).toBe(200);
    expect(out.json()).toMatchObject({ signedIn: false, login: { status: 'idle' } });
    expect(changed).toHaveBeenCalled();
    await app.close();
  });

  it('says why a sign-in cannot start, and cancels one', async () => {
    const flow = fakeFlow();
    const { app } = appWith(flow);
    const first = await app.inject({ method: 'POST', url: '/api/cursor/login' });
    expect(first.statusCode).toBe(202);
    const busy = await app.inject({ method: 'POST', url: '/api/cursor/login' });
    expect(busy.statusCode).toBe(500);
    flow.set({ status: 'awaiting_approval', url: LINK });
    const cancelled = await app.inject({ method: 'DELETE', url: '/api/cursor/login' });
    expect(cancelled.json().login).toEqual({ status: 'idle' });
    expect(flow.calls).toContain('cancel');
    await app.close();

    const missing = buildApp({
      auth: openAccess,
      projects: {} as never,
      cursor: {
        auth: createCursorAuth({ db, vault, env: {} }),
        login: createCursorLogin({
          command: [process.execPath, FAKE, 'ok', approval],
          logoutCommand: [],
          home: tmp,
          installed: () => false,
          onSignedIn: () => undefined,
          onSignedOut: () => undefined,
        }),
        installed: () => false,
        check: async () => 'unavailable',
      },
    });
    const refused = await missing.inject({ method: 'POST', url: '/api/cursor/login' });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: 'not_installed' });
    expect(refused.json().message).toContain('INSTALL_CURSOR=1');
    await missing.close();
  });
});
