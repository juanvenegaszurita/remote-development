import { spawn } from 'node:child_process';
import { lstatSync, mkdirSync, readdirSync, readFileSync, type Dirent } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

/**
 * Runtimes per project (F7-04). The project asks for versions in `mise.toml`,
 * `.mise.toml` or `.tool-versions` (at its root or in a repo folder); DevPod installs them
 * with `mise` into a shared folder, and Claude and the apps reach them through mise's shims.
 *
 * DevPod reads those files itself and runs `mise install <tool>@<version>` from a neutral
 * folder: mise never loads the project's configuration here, so its hooks, tasks and env
 * do not run with the server's network access.
 */

/** Tools mise installs from ready-made binaries (no compiler needed in the pod). */
export const RUNTIME_TOOLS = ['node', 'python', 'go', 'java', 'rust', 'bun', 'deno'] as const;

export const RUNTIME_FILES = ['mise.toml', '.mise.toml', '.tool-versions'] as const;

const VERSION = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,39}$/;
const SKIP_DIRS = new Set(['node_modules', 'vendor', 'target', 'dist', 'build']);

export interface RuntimeRequest {
  tool: string;
  version: string;
  /** File that asked for it, relative to the project. */
  file: string;
}

export interface SkippedRuntime extends RuntimeRequest {
  reason: string;
}

export interface MiseOptions {
  /** mise binary (absolute: the shims point to it). */
  bin: string;
  /** MISE_DATA_DIR: installs and shims, shared by every project. */
  dataDir: string;
}

/** `tool version [other versions]` lines; `#` starts a comment. */
export function parseToolVersions(text: string): Array<{ tool: string; version: string }> {
  const out: Array<{ tool: string; version: string }> = [];
  for (const raw of text.split('\n')) {
    const [tool, version] = raw.replace(/#.*/, '').trim().split(/\s+/);
    if (tool && version) out.push({ tool, version });
  }
  return out;
}

/**
 * The `[tools]` table of a mise.toml: `node = "22"`, `node = ["22", "20"]` (the first one)
 * or `node = { version = "22" }`. Anything else is left out.
 */
export function parseMiseToml(text: string): Array<{ tool: string; version: string }> {
  const out: Array<{ tool: string; version: string }> = [];
  let inTools = false;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('[')) {
      inTools = /^\[\s*tools\s*\]\s*(#.*)?$/.test(line);
      continue;
    }
    if (!inTools) continue;
    const match =
      /^["']?([A-Za-z0-9_:@/.-]+)["']?\s*=\s*(?:\[\s*|\{\s*version\s*=\s*)?["']([^"']+)["']/.exec(
        line,
      );
    if (match?.[1] && match[2]) out.push({ tool: match[1], version: match[2] });
  }
  return out;
}

function readConfig(dir: string, name: string): string | undefined {
  const file = join(dir, name);
  try {
    const info = lstatSync(file);
    // A link could point outside the project: only plain, small files count.
    if (!info.isFile() || info.size > 64 * 1024) return undefined;
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

/** Folders where a project declares its runtimes: the root and its first-level folders (the repos of a workspace). */
function configDirs(projectDir: string): string[] {
  const dirs = [projectDir];
  let entries: Dirent[];
  try {
    entries = readdirSync(projectDir, { withFileTypes: true });
  } catch {
    return dirs;
  }
  for (const entry of entries) {
    if (entry.isDirectory() && !entry.name.startsWith('.') && !SKIP_DIRS.has(entry.name)) {
      dirs.push(join(projectDir, entry.name));
    }
  }
  return dirs;
}

/** The runtimes a project asks for, without duplicates, and the ones DevPod will not install. */
export function findRuntimeRequests(projectDir: string): {
  requests: RuntimeRequest[];
  skipped: SkippedRuntime[];
} {
  const requests: RuntimeRequest[] = [];
  const skipped: SkippedRuntime[] = [];
  const seen = new Set<string>();
  for (const dir of configDirs(projectDir)) {
    for (const name of RUNTIME_FILES) {
      const text = readConfig(dir, name);
      if (text === undefined) continue;
      const file = relative(projectDir, join(dir, name));
      const found = name === '.tool-versions' ? parseToolVersions(text) : parseMiseToml(text);
      for (const { tool, version } of found) {
        const key = `${tool}@${version}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (!(RUNTIME_TOOLS as readonly string[]).includes(tool)) {
          skipped.push({ tool, version, file, reason: 'DevPod does not install this tool' });
        } else if (!VERSION.test(version)) {
          skipped.push({ tool, version, file, reason: 'invalid version' });
        } else {
          requests.push({ tool, version, file });
        }
      }
    }
  }
  return { requests, skipped };
}

/**
 * mise settings for whoever runs the shims (Claude and the apps): the shared runtimes,
 * the project's configuration trusted, writable folders in /tmp and no installing on the fly
 * (DevPod installs; Claude and the apps have no access to the runtimes' download sites).
 */
export function miseShimEnv(dataDir: string, projectDir: string): Record<string, string> {
  return {
    MISE_DATA_DIR: dataDir,
    MISE_CACHE_DIR: '/tmp/devpod-mise/cache',
    MISE_STATE_DIR: '/tmp/devpod-mise/state',
    MISE_CONFIG_DIR: '/tmp/devpod-mise/config',
    MISE_TRUSTED_CONFIG_PATHS: projectDir,
    MISE_AUTO_INSTALL: 'false',
    MISE_NOT_FOUND_AUTO_INSTALL: 'false',
    MISE_EXEC_AUTO_INSTALL: 'false',
    MISE_TASK_RUN_AUTO_INSTALL: 'false',
  };
}

export function shimsDir(dataDir: string): string {
  return join(dataDir, 'shims');
}

export interface InstallResult {
  ok: boolean;
  /** Last lines of mise's output. */
  output: string;
}

/** `mise install` of the requested versions, from a neutral folder and with no global configuration. */
export function installRuntimes(
  requests: readonly RuntimeRequest[],
  mise: MiseOptions,
  options: { timeoutMs?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<InstallResult> {
  if (requests.length === 0) return Promise.resolve({ ok: true, output: '' });
  mkdirSync(mise.dataDir, { recursive: true });
  const scratch = join(tmpdir(), 'devpod-mise-install');
  const base = options.env ?? process.env;
  const env: NodeJS.ProcessEnv = {
    PATH: base['PATH'] ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: base['HOME'] ?? scratch,
    LANG: 'C.UTF-8',
    MISE_DATA_DIR: mise.dataDir,
    MISE_CACHE_DIR: join(scratch, 'cache'),
    MISE_STATE_DIR: join(scratch, 'state'),
    MISE_CONFIG_DIR: join(scratch, 'config'),
    MISE_GLOBAL_CONFIG_FILE: join(scratch, 'config', 'none.toml'),
    MISE_YES: '1',
  };
  const specs = requests.map((r) => `${r.tool}@${r.version}`);
  return new Promise((resolve) => {
    let output = '';
    const child = spawn(mise.bin, ['install', ...specs], {
      cwd: mise.dataDir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const keep = (chunk: Buffer): void => {
      output = (output + chunk.toString('utf8')).slice(-8000);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => child.kill('SIGKILL'), options.timeoutMs ?? 15 * 60_000);
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: false, output: `could not run mise: ${err.message}` });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const lines = output.trim().split('\n').slice(-30).join('\n');
      resolve({ ok: code === 0, output: lines });
    });
  });
}

/** Text for Claude about what was installed and what was left out. */
export function describeRuntimes(
  requests: readonly RuntimeRequest[],
  skipped: readonly SkippedRuntime[],
  result: InstallResult,
): string {
  const lines: string[] = [];
  if (requests.length === 0 && skipped.length === 0) {
    lines.push(
      `No runtime versions requested (${RUNTIME_FILES.join(', ')} at the root or in a repo folder): the pod's own tools are used.`,
    );
  }
  if (requests.length > 0) {
    const list = requests.map((r) => `${r.tool}@${r.version} (${r.file})`).join(', ');
    lines.push(result.ok ? `Installed: ${list}.` : `Installing ${list} failed:\n${result.output}`);
  }
  for (const s of skipped) {
    lines.push(`Skipped ${s.tool}@${s.version} (${s.file}): ${s.reason}.`);
  }
  if (skipped.length > 0) {
    lines.push(`DevPod installs: ${RUNTIME_TOOLS.join(', ')}.`);
  }
  return lines.join('\n');
}
