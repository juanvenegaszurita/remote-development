import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { CursorLoginState } from '@devpod/shared';
import { CURSOR_KEY_ENV, cursorEnv, cursorHomeEnv } from '../agent/cursorRunner.js';
import { linkIn, plainText } from '../claude/login.js';

export type CursorLoginErrorCode = 'login_in_progress' | 'not_installed';

export class CursorLoginError extends Error {
  override name = 'CursorLoginError';
  constructor(
    readonly code: CursorLoginErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** Hosts the approval link may point to: it comes from the CLI, but it is still checked. */
const LINK_HOSTS = ['cursor.com', 'cursor.sh'];
const MAX_OUTPUT = 128 * 1024;

export interface CursorLogin {
  state(): CursorLoginState;
  /** Starts `cursor-agent login`; the link shows up in `state()` a moment later. */
  start(): CursorLoginState;
  /** Stops the CLI. */
  cancel(): CursorLoginState;
  /** `cursor-agent logout`: the account's sign-in is forgotten, whatever the CLI answers. */
  signOut(): Promise<void>;
}

export interface CursorLoginOptions {
  /** Runs `cursor-agent login` in a terminal: the PTY helper, then the program and `login`. */
  command: readonly string[];
  /** Runs `cursor-agent logout` (no terminal needed). */
  logoutCommand: readonly string[];
  /** The server's environment: only what Cursor's allowlist lets through reaches the CLI. */
  env?: NodeJS.ProcessEnv;
  /** The home of the user: Cursor's files go under its `.cursor`, where the turns look. */
  home: string;
  /** Whether the program is in the pod. */
  installed: () => boolean;
  /** The CLI ended well: the sign-in is made. */
  onSignedIn: () => void;
  onSignedOut: () => void;
  /** The whole sign-in. */
  timeoutMs?: number;
  onError?: (error: unknown) => void;
}

/**
 * Signs in to Cursor with the account, without an API key (F23), the counterpart of the Claude
 * sign-in (F19). `cursor-agent login` prints a link; the person opens it, signs in to Cursor
 * and approves, and the CLI notices by itself, saves the sign-in under `~/.cursor` and ends.
 *
 * Written from Cursor's documentation: it could not be run against a real CLI. If it ends
 * well that is all it takes: no output of the CLI is kept or sent to the PWA but the link.
 */
export function createCursorLogin(options: CursorLoginOptions): CursorLogin {
  const timeoutMs = options.timeoutMs ?? 10 * 60_000;
  const [file, ...args] = options.command;
  if (!file) throw new Error('cursor login command is empty');

  let state: CursorLoginState = { status: 'idle' };
  let child: ChildProcessWithoutNullStreams | null = null;
  let output = '';
  let timer: NodeJS.Timeout | undefined;
  let cancelled = false;
  let timedOut = false;

  /**
   * No API key (it would make the CLI skip the sign-in), the folders the turns use, and a
   * terminal that does not try to open a browser the pod does not have.
   */
  function childEnv(): NodeJS.ProcessEnv {
    const env = cursorEnv(options.env ?? process.env);
    Reflect.deleteProperty(env, CURSOR_KEY_ENV);
    return {
      ...env,
      ...cursorHomeEnv(options.home),
      TERM: 'xterm-256color',
      NO_OPEN_BROWSER: '1',
    };
  }

  function kill(): void {
    const current = child;
    if (!current) return;
    current.kill('SIGTERM');
    setTimeout(() => current.kill('SIGKILL'), 5_000).unref();
  }

  function settle(code: number | null): void {
    clearTimeout(timer);
    output = '';
    child = null;
    if (cancelled) {
      state = { status: 'idle' };
    } else if (timedOut) {
      state = { status: 'failed', error: 'Se acabó el tiempo. Inicia el proceso de nuevo.' };
    } else if (code === 0) {
      try {
        options.onSignedIn();
        state = { status: 'done' };
      } catch (error) {
        options.onError?.(error);
        state = { status: 'failed', error: 'No se pudo guardar la sesión. Revisa el servidor.' };
      }
    } else {
      state = {
        status: 'failed',
        error: 'Cursor no terminó el inicio de sesión. Intenta de nuevo.',
      };
    }
  }

  return {
    state: () => state,

    start() {
      if (child) throw new CursorLoginError('login_in_progress', 'a sign-in is already running');
      if (!options.installed())
        throw new CursorLoginError('not_installed', 'Cursor is not installed');
      output = '';
      cancelled = false;
      timedOut = false;
      state = { status: 'starting' };
      const spawned = spawn(file, args, { env: childEnv(), stdio: 'pipe' });
      child = spawned;
      spawned.stdout.on('data', (chunk: Buffer) => {
        output = (output + chunk.toString('utf8')).slice(-MAX_OUTPUT);
        if (state.status === 'starting') {
          const url = linkIn(plainText(output), LINK_HOSTS);
          if (url) state = { status: 'awaiting_approval', url };
        }
      });
      spawned.stderr.on('data', () => undefined);
      spawned.stdin.on('error', () => undefined);
      spawned.on('error', (error) => {
        options.onError?.(error);
        clearTimeout(timer);
        output = '';
        child = null;
        state = {
          status: 'failed',
          error:
            'No se pudo ejecutar el inicio de sesión (faltan python3 o cursor-agent en el pod).',
        };
      });
      spawned.on('close', (code) => {
        // An 'error' event (nothing to run) already settled the state.
        if (child === spawned) settle(code);
      });
      timer = setTimeout(() => {
        timedOut = true;
        kill();
      }, timeoutMs);
      return state;
    },

    cancel() {
      if (child) {
        cancelled = true;
        kill();
      }
      state = { status: 'idle' };
      return state;
    },

    async signOut() {
      const [program, ...rest] = options.logoutCommand;
      if (program) {
        await new Promise<void>((resolve) => {
          const logout = spawn(program, rest, {
            env: childEnv(),
            stdio: 'ignore',
            timeout: 15_000,
          });
          logout.on('error', (error) => {
            options.onError?.(error);
            resolve();
          });
          logout.on('close', () => resolve());
        });
      }
      // Whatever the CLI said, DevPod no longer counts the account as signed in.
      options.onSignedOut();
      state = { status: 'idle' };
    },
  };
}
