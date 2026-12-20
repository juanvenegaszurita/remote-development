import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { CLAUDE_LOGIN_CODE, type ClaudeLoginState } from '@devpod/shared';
import { claudeEnv } from '../agent/runner.js';
import { OAUTH_TOKEN, TOKEN_ENV } from './auth.js';

export type LoginErrorCode = 'login_in_progress' | 'not_waiting_for_code' | 'invalid_code';

export class LoginError extends Error {
  override name = 'LoginError';
  constructor(
    readonly code: LoginErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** Installed by the image, root-owned; see deploy/claude-pty.py. */
export const SYSTEM_PTY_HELPER = '/usr/local/libexec/devpod/claude-pty';
/** The same script in the repo, for development (the compiled server sits at the same depth). */
const REPO_PTY_HELPER = fileURLToPath(new URL('../../../../deploy/claude-pty.py', import.meta.url));

/** The helper that runs a program in a pseudo-terminal: the image's, or the repo's in development. */
export async function ptyHelperPath(): Promise<string> {
  return access(SYSTEM_PTY_HELPER).then(
    () => SYSTEM_PTY_HELPER,
    () => REPO_PTY_HELPER,
  );
}

/** Command that runs `claude setup-token` in a pseudo-terminal (python3 is in the image). */
export async function defaultLoginCommand(claude = 'claude'): Promise<string[]> {
  return ['python3', await ptyHelperPath(), claude, 'setup-token'];
}

export interface ClaudeLogin {
  state(): ClaudeLoginState;
  /** Starts `claude setup-token`; the link shows up in `state()` a moment later. */
  start(): ClaudeLoginState;
  /** Types the code Claude showed into the CLI. */
  submit(code: string): ClaudeLoginState;
  /** Stops the CLI and forgets what it printed. */
  cancel(): ClaudeLoginState;
}

export interface ClaudeLoginOptions {
  /** Program and arguments; the last ones are `claude setup-token`, through the PTY helper. */
  command: readonly string[];
  /** The server's environment: only what the CLI's allowlist lets through reaches it. */
  env?: NodeJS.ProcessEnv;
  /** Keeps the token the CLI printed; returns its expiry day. */
  onToken: (token: string) => { expiresAt: string };
  /** The whole sign-in. */
  timeoutMs?: number;
  /** After the code is sent, how long the CLI has to finish. */
  verifyTimeoutMs?: number;
  onError?: (error: unknown) => void;
}

/** Hosts the authorization link may point to: it comes from the CLI, but it is still checked. */
const LINK_HOSTS = ['claude.ai', 'claude.com', 'anthropic.com'];
const MAX_OUTPUT = 256 * 1024;

/**
 * What the terminal drew, as plain text. The CLI positions its words with cursor moves instead
 * of spaces, so those become spaces; every other escape sequence (colors, hyperlinks...) goes.
 */
export function plainText(raw: string): string {
  /* eslint-disable no-control-regex -- escape sequences are the point */
  return raw
    .replace(/\x1b\[[0-9;]*[GC]/g, ' ')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?<>=! ]*[@-~]/g, '')
    .replace(/\x1b[()][A-Za-z0-9]|\x1b[78=>]/g, '')
    .replace(/\r/g, '');
  /* eslint-enable no-control-regex */
}

/** The first https link of the text that points at one of `hosts` (or a subdomain of them). */
export function linkIn(text: string, hosts: readonly string[] = LINK_HOSTS): string | null {
  for (const match of text.matchAll(/https:\/\/[^\s"'<>]+/g)) {
    try {
      const url = new URL(match[0]);
      const host = url.hostname;
      if (hosts.some((h) => host === h || host.endsWith(`.${h}`))) return url.toString();
    } catch {
      // not a link
    }
  }
  return null;
}

function tokenIn(text: string): string | null {
  const found = [...text.matchAll(/sk-ant-oat\d{2}-[A-Za-z0-9_-]+/g)].map((m) => m[0]);
  const token = found.at(-1);
  return token !== undefined && OAUTH_TOKEN.test(token) ? token : null;
}

export function createClaudeLogin(options: ClaudeLoginOptions): ClaudeLogin {
  const { command, onToken } = options;
  const timeoutMs = options.timeoutMs ?? 10 * 60_000;
  const verifyTimeoutMs = options.verifyTimeoutMs ?? 90_000;
  const [file, ...args] = command;
  if (!file) throw new Error('login command is empty');

  let state: ClaudeLoginState = { status: 'idle' };
  let child: ChildProcessWithoutNullStreams | null = null;
  let output = '';
  let timers: NodeJS.Timeout[] = [];
  let cancelled = false;
  let timedOut: 'login' | 'verify' | null = null;
  let codeSent = false;

  /** The child's environment: no token of the pod and no API key, and a terminal type. */
  function childEnv(): NodeJS.ProcessEnv {
    const env = claudeEnv(options.env ?? process.env);
    Reflect.deleteProperty(env, TOKEN_ENV);
    env['TERM'] = 'xterm-256color';
    return env;
  }

  function stopTimers(): void {
    for (const timer of timers) clearTimeout(timer);
    timers = [];
  }

  function kill(): void {
    const current = child;
    if (!current) return;
    current.kill('SIGTERM');
    setTimeout(() => current.kill('SIGKILL'), 5_000).unref();
  }

  function onOutput(chunk: Buffer): void {
    output = (output + chunk.toString('utf8')).slice(-MAX_OUTPUT);
    if (state.status === 'starting') {
      const url = linkIn(plainText(output));
      if (url) state = { status: 'awaiting_code', url };
    }
  }

  function onExit(code: number | null): void {
    stopTimers();
    const text = plainText(output);
    output = '';
    child = null;
    if (cancelled) {
      state = { status: 'idle' };
      return;
    }
    if (timedOut === 'login') {
      state = { status: 'failed', error: 'Se acabó el tiempo. Inicia el proceso de nuevo.' };
      return;
    }
    if (timedOut === 'verify') {
      state = {
        status: 'failed',
        error: 'Claude no respondió al código. Inicia el proceso de nuevo.',
      };
      return;
    }
    const token = code === 0 ? tokenIn(text) : null;
    if (token) {
      try {
        const { expiresAt } = onToken(token);
        state = { status: 'done', expiresAt };
      } catch (error) {
        options.onError?.(error);
        state = { status: 'failed', error: 'No se pudo guardar el token. Revisa el servidor.' };
      }
      return;
    }
    state = {
      status: 'failed',
      error: codeSent
        ? 'Claude no aceptó el código. Inicia el proceso de nuevo y pega el código completo.'
        : 'No se pudo iniciar el inicio de sesión de Claude. Intenta de nuevo.',
    };
  }

  return {
    state: () => state,

    start() {
      if (child) throw new LoginError('login_in_progress', 'a sign-in is already running');
      output = '';
      cancelled = false;
      timedOut = null;
      codeSent = false;
      state = { status: 'starting' };
      const spawned = spawn(file, args, { env: childEnv(), stdio: 'pipe' });
      child = spawned;
      spawned.stdout.on('data', onOutput);
      // The terminal merges stderr into stdout; this one is only the helper's own.
      spawned.stderr.on('data', () => undefined);
      spawned.stdin.on('error', () => undefined);
      spawned.on('error', (error) => {
        options.onError?.(error);
        stopTimers();
        output = '';
        child = null;
        state = {
          status: 'failed',
          error: 'No se pudo ejecutar el inicio de sesión (faltan python3 o claude en el pod).',
        };
      });
      spawned.on('close', (code) => {
        // An 'error' event (nothing to run) already settled the state.
        if (child === spawned) onExit(code);
      });
      timers.push(
        setTimeout(() => {
          timedOut = 'login';
          kill();
        }, timeoutMs),
      );
      return state;
    },

    submit(code) {
      if (state.status !== 'awaiting_code' || !child) {
        throw new LoginError('not_waiting_for_code', 'there is no sign-in waiting for a code');
      }
      // Typed into a terminal: nothing but the code itself may go in.
      if (!CLAUDE_LOGIN_CODE.test(code)) throw new LoginError('invalid_code', 'invalid code');
      child.stdin.write(`${code}\r`);
      codeSent = true;
      state = { status: 'verifying' };
      timers.push(
        setTimeout(() => {
          timedOut = 'verify';
          kill();
        }, verifyTimeoutMs),
      );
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
  };
}
