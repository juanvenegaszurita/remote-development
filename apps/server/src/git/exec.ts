import { execFile } from 'node:child_process';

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
