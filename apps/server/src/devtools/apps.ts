import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, open, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { join } from 'node:path';
import { appUrl, appUrlVar, loadAppConfig, type AppSpec } from './appConfig.js';
import { bwrapArgs, checkSandbox, RUN_DIR, shQuote } from './sandbox.js';

/**
 * Runs the apps of a project's devpod.json in one network-less sandbox (F7-02). Each app
 * listens on 127.0.0.1:$PORT inside; socat turns the port into <runDir>/<port>.sock, which
 * the browser sandbox and app_fetch use. Logs go to <runDir>/logs/<app>.log.
 */
export interface AppSupervisorOptions {
  projectDir: string;
  runDir: string;
  /** PATH inside the sandbox (mise shims first). */
  path: string;
  /** Read-only folders the apps need (runtimes). */
  readOnly?: readonly string[];
  /** Extra environment for every app (mise's settings). */
  env?: Record<string, string>;
  bwrap?: string;
  /** How often readiness is asked. */
  pollMs?: number;
}

export interface AppState {
  name: string;
  url: string;
  port: number;
  status: 'starting' | 'ready' | 'exited' | 'stopped' | 'timeout';
  exitCode: number | null;
}

/** Answer of an app to app_fetch. */
export interface FetchResult {
  status: number;
  headers: Record<string, string>;
  body: string;
  truncated: boolean;
}

const LOG_TAIL_BYTES = 64 * 1024;
const FETCH_BODY_LIMIT = 64 * 1024;

export const socketOf = (runDir: string, port: number): string => join(runDir, `${port}.sock`);

/** One HTTP request to an app through its socket. */
export function fetchApp(
  socketPath: string,
  port: number,
  input: { method?: string; path: string; headers?: Record<string, string>; body?: string },
  timeoutMs = 30_000,
): Promise<FetchResult> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath,
        method: input.method ?? 'GET',
        path: input.path,
        headers: { host: `127.0.0.1:${port}`, ...(input.headers ?? {}) },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let truncated = false;
        res.on('data', (chunk: Buffer) => {
          if (size >= FETCH_BODY_LIMIT) {
            truncated = true;
            return;
          }
          chunks.push(chunk);
          size += chunk.length;
        });
        res.on('end', () => {
          const body = Buffer.concat(chunks);
          const headers: Record<string, string> = {};
          for (const [name, value] of Object.entries(res.headers)) {
            if (value !== undefined)
              headers[name] = Array.isArray(value) ? value.join(', ') : value;
          }
          resolve({
            status: res.statusCode ?? 0,
            headers,
            body: body.subarray(0, FETCH_BODY_LIMIT).toString('utf8'),
            truncated: truncated || body.length > FETCH_BODY_LIMIT,
          });
        });
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('the app did not answer in time')));
    req.on('error', reject);
    if (input.body !== undefined) req.write(input.body);
    req.end();
  });
}

/** The last lines of a log file (at most 64 KB are read). */
export async function tailFile(path: string, lines: number): Promise<string> {
  let handle;
  try {
    handle = await open(path, 'r');
  } catch {
    return '';
  }
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - LOG_TAIL_BYTES);
    const buffer = Buffer.alloc(size - start);
    await handle.read(buffer, 0, buffer.length, start);
    return buffer
      .toString('utf8')
      .split('\n')
      .slice(-lines - 1)
      .join('\n')
      .trimEnd();
  } finally {
    await handle.close();
  }
}

/** The sh script that starts the socket bridges and every app inside the sandbox. */
export function launcherScript(apps: readonly AppSpec[]): string {
  const lines = ['#!/bin/sh', '# Written by DevPod for this turn.', 'set -u'];
  for (const app of apps) {
    lines.push(
      `socat UNIX-LISTEN:${RUN_DIR}/${app.port}.sock,fork,unlink-early TCP:127.0.0.1:${app.port} 2>/dev/null &`,
    );
  }
  for (const app of apps) {
    const env = Object.entries({ ...app.env, PORT: String(app.port) })
      .map(([k, v]) => `${k}=${shQuote(v)}`)
      .join(' ');
    const log = `"${RUN_DIR}/logs/${app.name}`;
    lines.push(
      `( ( cd ${shQuote(app.dir)} && exec env ${env} sh -c ${shQuote(app.command)} ) >${log}.log" 2>&1; echo $? >${log}.exit" ) &`,
    );
  }
  lines.push('wait', '');
  return lines.join('\n');
}

export class AppSupervisor {
  private child: ChildProcess | null = null;
  private apps: AppSpec[] = [];
  private states = new Map<string, AppState>();
  private stderr = '';
  private sandboxChecked = false;

  constructor(private readonly options: AppSupervisorOptions) {}

  private get logsDir(): string {
    return join(this.options.runDir, 'logs');
  }

  /** Starts (or restarts) every app of devpod.json and waits until each one answers. */
  async start(): Promise<AppState[]> {
    const apps = await loadAppConfig(this.options.projectDir);
    if (!this.sandboxChecked) {
      checkSandbox(this.options.bwrap);
      this.sandboxChecked = true;
    }
    await this.stop();
    this.apps = apps;
    await rm(this.logsDir, { recursive: true, force: true });
    await mkdir(this.logsDir, { recursive: true });
    for (const app of apps) await rm(socketOf(this.options.runDir, app.port), { force: true });
    const script = join(this.options.runDir, 'launch.sh');
    await writeFile(script, launcherScript(apps), { mode: 0o700 });

    const env: Record<string, string> = {
      PATH: this.options.path,
      HOME: '/tmp',
      TMPDIR: '/tmp',
      LANG: 'C.UTF-8',
      ...(this.options.env ?? {}),
    };
    for (const app of apps) env[appUrlVar(app.name)] = appUrl(app.port);

    this.stderr = '';
    this.states = new Map(
      apps.map((app) => [
        app.name,
        {
          name: app.name,
          url: appUrl(app.port),
          port: app.port,
          status: 'starting',
          exitCode: null,
        },
      ]),
    );
    const child = spawn(
      this.options.bwrap ?? 'bwrap',
      [
        ...bwrapArgs({
          projectDir: this.options.projectDir,
          runDir: this.options.runDir,
          cwd: this.options.projectDir,
          env,
          readOnly: this.options.readOnly ?? [],
        }),
        'sh',
        `${RUN_DIR}/launch.sh`,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    child.stderr?.on('data', (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString('utf8')).slice(-4096);
    });
    child.on('exit', () => {
      if (this.child === child) this.child = null;
    });
    this.child = child;

    await Promise.all(apps.map((app) => this.waitReady(app, child)));
    return this.status();
  }

  private async waitReady(app: AppSpec, child: ChildProcess): Promise<void> {
    const state = this.states.get(app.name);
    if (!state) return;
    const deadline = Date.now() + app.readyTimeoutMs;
    const pollMs = this.options.pollMs ?? 250;
    while (Date.now() < deadline) {
      if (this.child !== child) return;
      const exit = await this.exitCode(app.name);
      if (exit !== null) {
        state.status = 'exited';
        state.exitCode = exit;
        return;
      }
      if (child.exitCode !== null || child.signalCode !== null) {
        state.status = 'exited';
        return;
      }
      try {
        await fetchApp(
          socketOf(this.options.runDir, app.port),
          app.port,
          { path: app.ready },
          5000,
        );
        state.status = 'ready';
        return;
      } catch {
        await new Promise((r) => setTimeout(r, pollMs));
      }
    }
    state.status = 'timeout';
  }

  private async exitCode(name: string): Promise<number | null> {
    try {
      const text = await readFile(join(this.logsDir, `${name}.exit`), 'utf8');
      const code = Number.parseInt(text.trim(), 10);
      return Number.isNaN(code) ? -1 : code;
    } catch {
      return null;
    }
  }

  async status(): Promise<AppState[]> {
    for (const state of this.states.values()) {
      if (state.status === 'stopped') continue;
      const exit = await this.exitCode(state.name);
      if (exit !== null) {
        state.status = 'exited';
        state.exitCode = exit;
      }
    }
    return [...this.states.values()].map((s) => ({ ...s }));
  }

  /** Why the sandbox itself failed, if it did (bubblewrap's own errors). */
  sandboxError(): string {
    return this.stderr.trim();
  }

  async logs(name: string, lines = 100): Promise<string> {
    if (!this.apps.some((a) => a.name === name))
      throw new Error(`no app named ${name} was started`);
    return tailFile(join(this.logsDir, `${name}.log`), Math.min(Math.max(lines, 1), 1000));
  }

  async fetch(
    name: string,
    input: { method?: string; path: string; headers?: Record<string, string>; body?: string },
  ): Promise<FetchResult> {
    const app = this.apps.find((a) => a.name === name);
    if (!app || !this.child) throw new Error(`app ${name} is not running: call app_start first`);
    const socket = socketOf(this.options.runDir, app.port);
    if (!existsSync(socket)) throw new Error(`app ${name} is not listening yet`);
    return fetchApp(socket, app.port, input);
  }

  /** Stops every app (the whole sandbox). */
  async stop(): Promise<void> {
    const child = this.child;
    this.child = null;
    for (const state of this.states.values()) {
      if (state.status !== 'exited') state.status = 'stopped';
    }
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
      }, 3000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill('SIGTERM');
    });
  }

  /** Synchronous stop on process exit. */
  kill(): void {
    this.child?.kill('SIGKILL');
    this.child = null;
  }
}
