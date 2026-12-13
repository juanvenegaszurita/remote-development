import { execFile, spawn } from 'node:child_process';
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
  /** Exit codes that are not failures (`git diff --no-index` exits 1 when files differ). */
  okExitCodes?: readonly number[];
  /** Larger outputs fail. Default 32 MiB. */
  maxBuffer?: number;
}

/** Runs a command without a shell. Rejects with stdout/stderr redacted of `secrets`. */
export function run(file: string, args: readonly string[], options: RunOptions): Promise<string> {
  const { cwd, env, timeoutMs = 120_000, secrets = [], okExitCodes = [] } = options;
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        cwd,
        env,
        timeout: timeoutMs,
        maxBuffer: options.maxBuffer ?? 32 * 1024 * 1024,
        encoding: 'utf8',
      },
      (error, stdout, stderr) => {
        if (error && !(typeof error.code === 'number' && okExitCodes.includes(error.code))) {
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
  // Reads (status, diff) never take the index lock while Claude may be running git too.
  GIT_OPTIONAL_LOCKS: '0',
} as const;

export interface GitRunOptions {
  cwd: string;
  /** Project token, for clone, fetch and push only. Passed via GIT_ASKPASS. */
  token?: string | undefined;
  timeoutMs?: number;
  okExitCodes?: readonly number[];
  maxBuffer?: number;
  /** Extra non-secret variables (GIT_DIR, GIT_WORK_TREE). */
  env?: Readonly<Record<string, string>>;
}

/** Runs git hardened; with a token, it lives only in this git's environment. */
export async function runGit(args: readonly string[], options: GitRunOptions): Promise<string> {
  const { cwd, token, timeoutMs, okExitCodes, maxBuffer } = options;
  const env = baseEnv({
    ...options.env,
    ...HARDENED_GIT_ENV,
    // No home either: nothing like ~/.netrc or ~/.ssh near the token.
    ...(token === undefined ? {} : { HOME: '/nonexistent', ...(await tokenEnv(token)) }),
  });
  return run('git', [...HARDENED_GIT_ARGS, ...args], {
    cwd,
    env,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(token === undefined ? {} : { secrets: [token] }),
    ...(okExitCodes === undefined ? {} : { okExitCodes }),
    ...(maxBuffer === undefined ? {} : { maxBuffer }),
  });
}

/**
 * Hardened git without a token whose output is cut at `limitBytes` (the process is ended
 * there). For patches, which can be huge. Exit codes in okExitCodes are not failures.
 */
export function runGitCapped(
  args: readonly string[],
  options: {
    cwd: string;
    limitBytes: number;
    okExitCodes?: readonly number[];
    timeoutMs?: number;
    env?: Readonly<Record<string, string>>;
  },
): Promise<{ stdout: string; truncated: boolean }> {
  const { cwd, limitBytes, okExitCodes = [], timeoutMs = 60_000 } = options;
  return new Promise((resolve, reject) => {
    const child = spawn('git', [...HARDENED_GIT_ARGS, ...args], {
      cwd,
      env: baseEnv({ ...options.env, ...HARDENED_GIT_ENV }),
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: timeoutMs,
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let truncated = false;
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      if (truncated) return;
      if (size + chunk.length > limitBytes) {
        chunks.push(chunk.subarray(0, limitBytes - size));
        size = limitBytes;
        truncated = true;
        child.kill('SIGTERM');
        return;
      }
      chunks.push(chunk);
      size += chunk.length;
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-4096);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (truncated || code === 0 || (code !== null && okExitCodes.includes(code))) {
        // A cut can split a multi-byte character: drop a trailing replacement char.
        resolve({ stdout: truncated ? text.replace(/\uFFFD$/, '') : text, truncated });
        return;
      }
      reject(new GitError(`git ${args[0] ?? ''} failed: ${stderr.trim()}`, args, stderr.trim()));
    });
  });
}
