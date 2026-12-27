import { spawn, type ChildProcess } from 'node:child_process';
import { isAbsolute } from 'node:path';
import type { StreamEvent } from '@devpod/shared';
import { rootEntries } from '../devtools/sandbox.js';
import { redact } from '../git/exec.js';
import { CursorStreamParser } from './cursorParser.js';
import { LineBuffer } from './parser.js';
import {
  isClaudeSessionId,
  reapGroup,
  STDERR_LIMIT,
  type Runner,
  type TurnHandle,
  type TurnOutcome,
} from './runner.js';

/**
 * Runs a turn with Cursor's CLI (F22): `cursor-agent -p --output-format stream-json`. It is
 * the same `Runner` as Claude's, so a conversation does not care which one answers.
 *
 * Written from Cursor's documentation: it could not be run against a real `cursor-agent` when
 * this was made, so every flag below is the first thing to check on the first real turn.
 *
 * What Claude gets from DevPod and Cursor does not: global agents, connectors and the test
 * tools (apps and browser). They are Claude Code features; here the turn is the plain chat.
 */

/** The API key; read at each turn (an admin can change it while the server runs). */
export const CURSOR_KEY_ENV = 'CURSOR_API_KEY';

/** Variables the `cursor-agent` process may inherit. Never Claude's token, nor any secret. */
export const CURSOR_ENV_ALLOWLIST = [
  CURSOR_KEY_ENV,
  'PATH',
  'HOME',
  'USER',
  'SHELL',
  'LANG',
  'LC_ALL',
  'TZ',
  'TMPDIR',
  'TERM',
] as const;

export function cursorEnv(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of CURSOR_ENV_ALLOWLIST) {
    const value = source[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

/**
 * Where Cursor keeps its settings and its sign-in: inside `~/.cursor`, the one folder the
 * sandbox of a turn keeps. The turns and the sign-in (F23) must use the same ones, or a login
 * would be made where no turn looks.
 */
export function cursorHomeEnv(home: string): Record<string, string> {
  return {
    XDG_CONFIG_HOME: `${home}/.cursor/xdg/config`,
    XDG_DATA_HOME: `${home}/.cursor/xdg/data`,
  };
}

/**
 * The prompt travels as an argument (that is how the CLI takes it), so it has a limit well
 * under the kernel's 128 KB per argument.
 */
export const CURSOR_MAX_PROMPT = 100_000;

export function cursorArgs(options: {
  prompt: string;
  resumeSessionId?: string | undefined;
  model?: string | undefined;
}): string[] {
  if (options.resumeSessionId !== undefined && !isClaudeSessionId(options.resumeSessionId)) {
    throw new Error('resume session id must be a UUID');
  }
  return [
    '-p',
    '--output-format',
    'stream-json',
    // Headless: nothing can ask. What the turn can touch is what the sandbox lets it.
    '--force',
    ...(options.model ? ['--model', options.model] : []),
    ...(options.resumeSessionId ? ['--resume', options.resumeSessionId] : []),
    // A leading space: a message that starts with "-" is not taken for a flag.
    options.prompt.startsWith('-') ? ` ${options.prompt}` : options.prompt,
  ];
}

export interface CursorSandbox {
  bwrap?: string;
  /** The home of the user: an empty one is made, and only `.cursor` of the real one is kept. */
  home: string;
}

/**
 * Cursor has no sandbox like Claude's, so its process runs inside bubblewrap: it sees the
 * system read-only, its own project folder and its own `.cursor` folder, and nothing else (not
 * the other projects, not DevPod's data, not Claude's files). Unlike the sandbox of the apps it
 * keeps the network, because the CLI talks to Cursor's servers. It has no GitHub credentials,
 * so it cannot push either.
 */
export function cursorBwrapArgs(spec: {
  projectDir: string;
  home: string;
  env: Record<string, string>;
}): string[] {
  const cursorHome = `${spec.home}/.cursor`;
  const args = [
    '--unshare-user',
    '--unshare-pid',
    '--unshare-ipc',
    '--unshare-uts',
    '--die-with-parent',
    '--new-session',
    ...rootEntries(),
    '--proc',
    '/proc',
    '--dev',
    '/dev',
    '--tmpfs',
    '/tmp',
    '--dir',
    '/run',
    // A home that is empty, except for what Cursor keeps (its login, chats and settings).
    '--tmpfs',
    spec.home,
    '--bind-try',
    cursorHome,
    cursorHome,
    '--bind',
    spec.projectDir,
    spec.projectDir,
    '--chdir',
    spec.projectDir,
    '--clearenv',
  ];
  for (const [name, value] of Object.entries(spec.env)) args.push('--setenv', name, value);
  return args;
}

/** What bubblewrap prints when the pod cannot give it namespaces. */
const SANDBOX_BROKEN =
  /bwrap: (No permissions to create a new namespace|Failed to make \/ slave|Can't mount proc|Creating new namespace failed)/;

export interface CursorRunnerOptions {
  /** Executable and leading args; tests use [node, fake-cursor.mjs]. */
  command?: readonly string[];
  env?: NodeJS.ProcessEnv;
  /** Without it the process runs as it is: tests, and development without bubblewrap. */
  sandbox?: CursorSandbox | undefined;
  /** `--model`; empty: the account's default. */
  model?: string | undefined;
  stopGraceMs?: number;
  killGraceMs?: number;
  maxTurnMs?: number;
  /** No output at all for this long: the CLI is stuck, and the turn is cut. */
  idleMs?: number;
  /**
   * A to-do list tool (`updateTodos`) that has not finished after this long, with nothing else
   * said: it is bookkeeping and answers at once, so the CLI is stuck on it.
   */
  todoStallMs?: number;
  /** After the result the process has this long to exit by itself before it is closed. */
  afterResultMs?: number;
  /** How often the watchdog looks. */
  checkMs?: number;
}

/** Bookkeeping tools of the CLI: they never take long, so a pending one is a stuck CLI. */
const TODO_TOOL = /todo/i;

const failedHandle = (error: string): TurnHandle => ({
  done: Promise.resolve({
    status: 'failed',
    exitCode: null,
    signal: null,
    claudeSessionId: null,
    result: null,
    stderr: '',
    warnings: [],
    error,
  }),
  stop() {},
});

export function createCursorRunner(options: CursorRunnerOptions = {}): Runner {
  const {
    command = ['cursor-agent'],
    env = process.env,
    stopGraceMs = 10_000,
    killGraceMs = 5_000,
    maxTurnMs = 30 * 60_000,
    idleMs = 10 * 60_000,
    todoStallMs = 45_000,
    afterResultMs = 5_000,
    checkMs = 5_000,
  } = options;
  const [file, ...prefix] = command;
  if (!file) throw new Error('cursor command is empty');

  return {
    runTurn({ projectDir, prompt, resumeSessionId, onEvent }) {
      if (!isAbsolute(projectDir)) throw new Error('projectDir must be absolute');
      if (prompt.length > CURSOR_MAX_PROMPT) {
        return failedHandle(
          'El mensaje es demasiado largo para Cursor. Acórtalo e inténtalo de nuevo.',
        );
      }
      // Read at each turn: an admin can change the key without a restart.
      const apiKey = env[CURSOR_KEY_ENV];
      const baseEnv = cursorEnv(env);
      const home = baseEnv['HOME'] ?? options.sandbox?.home ?? '/home/dev';
      // Everything Cursor writes goes under ~/.cursor, the one folder the sandbox keeps.
      const turnEnv: Record<string, string> = {
        ...(Object.fromEntries(
          Object.entries(baseEnv).filter(
            (entry): entry is [string, string] => entry[1] !== undefined,
          ),
        ) as Record<string, string>),
        ...cursorHomeEnv(home),
        // Nothing of the repo or the user's git configuration runs in the turn.
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_TERMINAL_PROMPT: '0',
      };

      const cliArgs = [...prefix, ...cursorArgs({ prompt, resumeSessionId, model: options.model })];
      const sandboxed = options.sandbox !== undefined;
      const child: ChildProcess = sandboxed
        ? spawn(
            options.sandbox?.bwrap ?? 'bwrap',
            [
              ...cursorBwrapArgs({ projectDir, home: options.sandbox?.home ?? home, env: turnEnv }),
              '--',
              file,
              ...cliArgs,
            ],
            {
              cwd: projectDir,
              env: { PATH: baseEnv['PATH'] ?? '/usr/bin:/bin' },
              detached: true,
              stdio: ['ignore', 'pipe', 'pipe'],
            },
          )
        : spawn(file, cliArgs, {
            cwd: projectDir,
            env: turnEnv,
            detached: true,
            stdio: ['ignore', 'pipe', 'pipe'],
          });

      const parser = new CursorStreamParser();
      const lines = new LineBuffer();
      let stderr = '';
      let stopRequested = false;
      // Why the turn was cut, if it was: the person, the result already in, or a stuck CLI.
      let cutBy: 'user' | 'result' | 'stalled' | 'max' | null = null;
      let stalledBecause: string | undefined;
      let lastOutputAt = Date.now();
      /** Tools that started and have not finished: by id, with their name and when. */
      const pending = new Map<string, { name: string; since: number }>();
      let claudeSessionId: string | null = null;
      let result: TurnOutcome['result'] = null;
      const timers: NodeJS.Timeout[] = [];

      const signalGroup = (signal: NodeJS.Signals): void => {
        if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
        try {
          process.kill(-child.pid, signal);
        } catch {
          child.kill(signal);
        }
      };
      const stop = (reason: NonNullable<typeof cutBy> = 'user'): void => {
        if (stopRequested) return;
        stopRequested = true;
        cutBy = reason;
        signalGroup('SIGINT');
        timers.push(
          setTimeout(() => signalGroup('SIGTERM'), stopGraceMs),
          setTimeout(() => signalGroup('SIGKILL'), stopGraceMs + killGraceMs),
        );
      };

      const emit = (line: string): void => {
        for (const event of parser.parseLine(line)) {
          // Only a UUID is kept: it goes back to the CLI as --resume on the next turn.
          if (event.type === 'session_init' && isClaudeSessionId(event.claudeSessionId)) {
            claudeSessionId = event.claudeSessionId;
          }
          if (event.type === 'turn_result') {
            if (isClaudeSessionId(event.claudeSessionId)) claudeSessionId = event.claudeSessionId;
            result = event;
          }
          if (event.type === 'tool_use') {
            pending.set(event.toolUseId, { name: event.name, since: Date.now() });
          }
          if (event.type === 'tool_result') pending.delete(event.toolUseId);
          if (event.type === 'turn_result') {
            // The answer is in. If the CLI does not exit by itself it is closed, or the chat
            // (and the whole project) would wait for a process that has nothing left to do.
            timers.push(setTimeout(() => stop('result'), afterResultMs));
          }
          onEvent(event as StreamEvent);
        }
      };

      child.stdout?.on('data', (chunk: Buffer) => {
        lastOutputAt = Date.now();
        lines.push(chunk).forEach(emit);
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString('utf8')).slice(-STDERR_LIMIT);
      });
      timers.push(setTimeout(() => stop('max'), maxTurnMs));
      // A CLI that says nothing, or that stops on a to-do list, would hold the turn (and with
      // it the project's queue) until `maxTurnMs`.
      const watchdog = setInterval(() => {
        if (stopRequested) return;
        const now = Date.now();
        const quiet = now - lastOutputAt;
        const todo = [...pending.values()].find(
          (tool) => TODO_TOOL.test(tool.name) && now - tool.since > todoStallMs,
        );
        if (todo && quiet > todoStallMs) {
          stalledBecause = `Cursor se quedó esperando en la herramienta ${todo.name} (su lista de tareas) y no siguió. Escribe «continúa» para retomar la conversación.`;
          stop('stalled');
        } else if (quiet > idleMs) {
          stalledBecause = `Cursor dejó de responder (${Math.round(idleMs / 60_000)} minutos sin actividad). Escribe «continúa» para retomar la conversación.`;
          stop('stalled');
        }
      }, checkMs);
      watchdog.unref();

      const done = new Promise<TurnOutcome>((resolve) => {
        let spawnError: string | undefined;
        child.on('error', (error) => {
          spawnError = error.message;
        });
        child.on('exit', () => reapGroup(child.pid, killGraceMs));
        child.on('close', (exitCode, signal) => {
          clearInterval(watchdog);
          for (const timer of timers) clearTimeout(timer);
          lines.flush().forEach(emit);
          const sandboxBroken = sandboxed && result === null && SANDBOX_BROKEN.test(stderr);
          const status: TurnOutcome['status'] = sandboxBroken
            ? 'sandbox_unavailable'
            : cutBy === 'stalled'
              ? 'failed'
              : // The answer arrived and we only closed the process that did not leave.
                cutBy === 'result' && result !== null
                ? 'completed'
                : stopRequested
                  ? 'stopped'
                  : exitCode === 0 && result !== null && !spawnError
                    ? 'completed'
                    : 'failed';
          resolve({
            status,
            exitCode,
            signal,
            claudeSessionId,
            result,
            stderr: redact(stderr, apiKey ? [apiKey] : []),
            warnings: parser.warnings,
            ...(spawnError ? { error: spawnError } : {}),
            ...(cutBy === 'stalled' && stalledBecause ? { error: stalledBecause } : {}),
          });
        });
      });

      return { done, stop: () => stop('user') };
    },
  };
}
