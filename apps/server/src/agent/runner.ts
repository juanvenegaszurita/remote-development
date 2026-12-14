import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { AGENT_NAME, type StreamEvent } from '@devpod/shared';
import type { CliAgents } from '../agents/store.js';
import { redact } from '../git/exec.js';
import type { DevTools, TurnTools } from '../devtools/turn.js';
import { LineBuffer, StreamParser, type ParserWarning } from './parser.js';

/**
 * Variables the `claude` process may inherit. Everything else (MASTER_KEY, GitHub and
 * Coolify tokens, ANTHROPIC_API_KEY, DEVPOD_GIT_TOKEN...) is dropped.
 */
export const CLAUDE_ENV_ALLOWLIST = [
  'CLAUDE_CODE_OAUTH_TOKEN',
  'DISABLE_AUTOUPDATER',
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

/** Never passed, even if someone adds it to the allowlist: in -p it replaces the subscription. */
const FORBIDDEN_ENV = new Set(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']);

export function claudeEnv(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of CLAUDE_ENV_ALLOWLIST) {
    const value = source[name];
    if (value !== undefined && !FORBIDDEN_ENV.has(name)) env[name] = value;
  }
  return env;
}

/** The turn's test tools add mise's settings and put its shims first in PATH. */
export function turnEnv(base: NodeJS.ProcessEnv, tools: TurnTools | null): NodeJS.ProcessEnv {
  if (!tools) return base;
  const env: NodeJS.ProcessEnv = { ...base };
  for (const [name, value] of Object.entries(tools.env)) {
    if (!FORBIDDEN_ENV.has(name)) env[name] = value;
  }
  if (tools.pathPrefix.length > 0) {
    env['PATH'] = [...tools.pathPrefix, base['PATH'] ?? '/usr/local/bin:/usr/bin:/bin'].join(':');
  }
  return env;
}

/** Claude Code session ids are UUIDs; anything else never reaches --resume. */
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isClaudeSessionId = (value: string): boolean => SESSION_ID.test(value);

export function claudeArgs(
  projectDir: string,
  resumeSessionId?: string,
  extra: readonly string[] = [],
): string[] {
  if (resumeSessionId !== undefined && !isClaudeSessionId(resumeSessionId)) {
    throw new Error('resume session id must be a UUID');
  }
  // The sandbox denies /workspace/projects; each turn re-opens only its own project.
  const settings = { sandbox: { filesystem: { allowRead: [projectDir] } } };
  return [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--permission-mode',
    'acceptEdits',
    '--settings',
    JSON.stringify(settings),
    ...extra,
    ...(resumeSessionId ? ['--resume', resumeSessionId] : []),
  ];
}

export type TurnStatus = 'completed' | 'failed' | 'stopped' | 'sandbox_unavailable';

export interface TurnOutcome {
  status: TurnStatus;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  /** From turn_result (or session_init if the turn did not finish). */
  claudeSessionId: string | null;
  result: Extract<StreamEvent, { type: 'turn_result' }> | null;
  /** Last 4 KB of stderr, without the OAuth token. */
  stderr: string;
  warnings: ParserWarning[];
  error?: string;
}

export interface TurnHandle {
  readonly done: Promise<TurnOutcome>;
  /** SIGINT, then SIGTERM and SIGKILL if the process does not exit. Idempotent. */
  stop(): void;
}

export interface RunTurnOptions {
  /** Absolute project folder (from ProjectPaths.projectDir). */
  projectDir: string;
  prompt: string;
  resumeSessionId?: string | undefined;
  /** Global agents (F10-01), passed with --agents through a file of the turn. */
  agents?: CliAgents | undefined;
  /** Runs the turn as this agent (--agent): one of `agents`. Only in a new session. */
  agent?: string | undefined;
  onEvent: (event: StreamEvent) => void;
}

export interface RunnerOptions {
  /** Executable and leading args; tests use [node, fake-claude.mjs]. */
  command?: readonly string[];
  env?: NodeJS.ProcessEnv;
  /** Grace periods for stop(): SIGINT -> SIGTERM -> SIGKILL. */
  stopGraceMs?: number;
  killGraceMs?: number;
  /** A turn longer than this is stopped. */
  maxTurnMs?: number;
  /** Test tools for each turn (F7): MCP servers for the apps and the browser. */
  devTools?: DevTools;
}

export interface Runner {
  runTurn(options: RunTurnOptions): TurnHandle;
}

const STDERR_LIMIT = 4096;

/** True while some process of the group is alive. */
function groupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * After the CLI exits, ends what it left running in its group (a dev server or a watcher
 * started in the background): SIGTERM now, SIGKILL after the grace if anything remains.
 */
function reapGroup(pgid: number | undefined, graceMs: number): void {
  if (pgid === undefined || !groupAlive(pgid)) return;
  try {
    process.kill(-pgid, 'SIGTERM');
  } catch {
    return;
  }
  setTimeout(() => {
    if (!groupAlive(pgid)) return;
    try {
      process.kill(-pgid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  }, graceMs).unref();
}

export function createRunner(options: RunnerOptions = {}): Runner {
  const {
    command = ['claude'],
    env = process.env,
    stopGraceMs = 10_000,
    killGraceMs = 5_000,
    maxTurnMs = 30 * 60_000,
  } = options;
  const [file, ...prefix] = command;
  if (!file) throw new Error('runner command is empty');
  const oauthToken = env['CLAUDE_CODE_OAUTH_TOKEN'];

  return {
    runTurn({ projectDir, prompt, resumeSessionId, onEvent, agents, agent }) {
      if (!isAbsolute(projectDir)) throw new Error('projectDir must be absolute');
      if (agent !== undefined && (!AGENT_NAME.test(agent) || !agents || !(agent in agents))) {
        throw new Error('the turn agent must be one of the agents passed');
      }
      // The definitions go in a file only the server's user reads: a long prompt never hits
      // the argv size limit and nothing shows them in `ps`.
      let agentsDir: string | null = null;
      const agentArgs: string[] = [];
      if (agents && Object.keys(agents).length > 0) {
        agentsDir = mkdtempSync(join(tmpdir(), 'devpod-agents-'));
        const file = join(agentsDir, 'agents.json');
        writeFileSync(file, JSON.stringify(agents), { mode: 0o600 });
        agentArgs.push('--agents', file);
        if (agent !== undefined) agentArgs.push('--agent', agent);
      }

      const parser = new StreamParser();
      const lines = new LineBuffer();
      let stderr = '';
      let stopRequested = false;
      let sandboxBroken = false;
      let claudeSessionId: string | null = null;
      let result: TurnOutcome['result'] = null;
      const timers: NodeJS.Timeout[] = [];

      let tools: TurnTools | null = null;
      try {
        tools = options.devTools?.prepare(projectDir) ?? null;
      } catch {
        // Without its test tools the turn still runs.
        tools = null;
      }
      const child: ChildProcess = spawn(
        file,
        [
          ...prefix,
          ...claudeArgs(projectDir, resumeSessionId, [...(tools?.args ?? []), ...agentArgs]),
        ],
        {
          cwd: projectDir,
          env: turnEnv(claudeEnv(env), tools),
          // Own process group, so stop() also reaches the commands Claude started.
          detached: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        },
      );

      const signalGroup = (signal: NodeJS.Signals): void => {
        if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
        try {
          process.kill(-child.pid, signal);
        } catch {
          child.kill(signal);
        }
      };

      const stop = (): void => {
        if (stopRequested) return;
        stopRequested = true;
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
          onEvent(event);
          if (event.type === 'sandbox_unavailable' && !sandboxBroken) {
            sandboxBroken = true;
            stop();
          }
        }
      };

      child.stdout?.on('data', (chunk: Buffer) => lines.push(chunk).forEach(emit));
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString('utf8')).slice(-STDERR_LIMIT);
      });
      // The prompt goes through stdin: no argv length limit, no "-..." taken as a flag.
      child.stdin?.on('error', () => undefined);
      child.stdin?.end(prompt);

      timers.push(setTimeout(stop, maxTurnMs));

      const done = new Promise<TurnOutcome>((resolve) => {
        let spawnError: string | undefined;
        child.on('error', (error) => {
          spawnError = error.message;
        });
        // On exit, not close: a leftover that holds stdout open would delay close forever.
        child.on('exit', () => reapGroup(child.pid, killGraceMs));
        child.on('close', (exitCode, signal) => {
          for (const timer of timers) clearTimeout(timer);
          try {
            tools?.cleanup();
            if (agentsDir !== null) rmSync(agentsDir, { recursive: true, force: true });
          } catch {
            // A folder of /tmp left behind is harmless.
          }
          lines.flush().forEach(emit);
          const status: TurnStatus = sandboxBroken
            ? 'sandbox_unavailable'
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
            stderr: oauthToken ? redact(stderr, [oauthToken]) : stderr,
            warnings: parser.warnings,
            ...(spawnError ? { error: spawnError } : {}),
          });
        });
      });

      return { done, stop };
    },
  };
}
