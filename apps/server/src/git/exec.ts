import { execFile } from 'node:child_process';
import { tokenEnv } from './askpass.js';

export class GitError extends Error {
  override name = 'GitError';
  constructor(
    message: string,
    readonly args: readonly string[],
    readonly stderr: string,
  ) {
    super(message);
  }
}

export interface RunOptions {
  cwd: string;
  /** Full environment for the child: nothing is inherited implicitly. */
  env: NodeJS.ProcessEnv;
  timeoutMs?: number;
  /** Values that must never appear in errors (tokens). */
  secrets?: readonly string[];
}

/** Runs a command without a shell. Rejects with stdout/stderr redacted of `secrets`. */
export function run(file: string, args: readonly string[], options: RunOptions): Promise<string> {
  const { cwd, env, timeoutMs = 120_000, secrets = [] } = options;
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { cwd, env, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8' },
      (error, stdout, stderr) => {
        if (error) {
          const clean = redact(`${stderr}`.trim() || error.message, secrets);
          reject(new GitError(`${file} ${args[0] ?? ''} failed: ${clean}`, args, clean));
          return;
        }
        resolve(stdout);
      },
    );
  });
}

export function redact(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length > 0) out = out.split(secret).join('[redacted]');
  }
  return out;
}

/** Minimal environment for git and tools: no tokens of other projects, no API keys. */
export function baseEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env['PATH'] ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: process.env['HOME'] ?? '/home/dev',
    LANG: 'C.UTF-8',
    GIT_TERMINAL_PROMPT: '0',
  };
  return { ...env, ...extra };
}

/**
 * In front of every git the server runs. The server and `claude` are the same user, and
 * Claude can write the project's .git and maybe the user's ~/.gitconfig: no hook,
 * fsmonitor or credential helper planted there may run with the server's rights (it holds
 * MASTER_KEY) or see a token.
 */
export const HARDENED_GIT_ARGS = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'credential.helper=',
] as const;

/** Ignores the user's and the system's git config (the global one is user-writable). */
export const HARDENED_GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
} as const;

export interface GitRunOptions {
  cwd: string;
  /** Project token, for clone, fetch and push only. Passed via GIT_ASKPASS. */
  token?: string | undefined;
  timeoutMs?: number;
}

/** Runs git hardened; with a token, it lives only in this git's environment. */
export async function runGit(args: readonly string[], options: GitRunOptions): Promise<string> {
  const { cwd, token, timeoutMs } = options;
  const env = baseEnv({
    ...HARDENED_GIT_ENV,
    // No home either: nothing like ~/.netrc or ~/.ssh near the token.
    ...(token === undefined ? {} : { HOME: '/nonexistent', ...(await tokenEnv(token)) }),
  });
  return run('git', [...HARDENED_GIT_ARGS, ...args], {
    cwd,
    env,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(token === undefined ? {} : { secrets: [token] }),
  });
}
