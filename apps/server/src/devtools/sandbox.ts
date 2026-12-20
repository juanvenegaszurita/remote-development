import { spawnSync } from 'node:child_process';
import { lstatSync, readlinkSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * bubblewrap sandboxes for the apps of a project and for the browser (F7). Unlike Claude's
 * Bash sandbox they have no network at all (`--unshare-all`): the only way in or out is the
 * folder of the turn (`/run/devpod`), where each app port is a unix socket.
 */
export interface SandboxSpec {
  /** Project folder: mounted read-write at the same path, so paths match Claude's. */
  projectDir: string;
  /** Folder of the turn, mounted read-write at RUN_DIR. */
  runDir: string;
  /** Working directory inside the sandbox. */
  cwd: string;
  /** The whole environment: nothing else is inherited. */
  env: Record<string, string>;
  /** Extra folders seen read-only at their own path (runtimes, the browser). */
  readOnly?: readonly string[];
}

/** Where the folder of the turn is inside every sandbox. */
export const RUN_DIR = '/run/devpod';

/** System folders the sandbox sees read-only; the rest of the pod does not exist inside. */
const SYSTEM_DIRS = ['/usr', '/etc', '/opt'];
/** In merged-/usr systems these are symlinks into /usr: recreated as such. */
const ROOT_LINKS = ['/bin', '/sbin', '/lib', '/lib32', '/lib64'];

export class SandboxUnavailableError extends Error {
  override name = 'SandboxUnavailableError';
}

/** Folders of the running Node, when it lives outside /usr (nvm in development). */
export function nodeDirs(): string[] {
  const prefix = dirname(dirname(process.execPath));
  return prefix.startsWith('/usr/') || prefix === '/usr' ? [] : [prefix];
}

export function rootEntries(): string[] {
  const args: string[] = [];
  for (const path of ROOT_LINKS) {
    let info;
    try {
      info = lstatSync(path);
    } catch {
      continue;
    }
    if (info.isSymbolicLink()) args.push('--symlink', readlinkSync(path), path);
    else if (info.isDirectory()) args.push('--ro-bind', path, path);
  }
  for (const path of SYSTEM_DIRS) args.push('--ro-bind-try', path, path);
  return args;
}

export function bwrapArgs(spec: SandboxSpec): string[] {
  const args = [
    '--unshare-all',
    '--die-with-parent',
    '--new-session',
    ...rootEntries(),
    // Its own /proc: only the sandbox's processes, never the server's environment.
    '--proc',
    '/proc',
    '--dev',
    '/dev',
    '--tmpfs',
    '/tmp',
    '--dir',
    '/run',
  ];
  for (const path of spec.readOnly ?? []) args.push('--ro-bind', path, path);
  args.push('--bind', spec.projectDir, spec.projectDir, '--bind', spec.runDir, RUN_DIR);
  args.push('--chdir', spec.cwd, '--clearenv');
  for (const [name, value] of Object.entries(spec.env)) args.push('--setenv', name, value);
  return args;
}

/**
 * Whether bubblewrap can build a sandbox here. In Docker it needs user namespaces and,
 * for its own /proc, `security_opt: systempaths=unconfined`.
 */
export function checkSandbox(bwrap = 'bwrap'): void {
  const result = spawnSync(
    bwrap,
    [
      '--unshare-all',
      '--die-with-parent',
      ...rootEntries(),
      '--proc',
      '/proc',
      '--dev',
      '/dev',
      'true',
    ],
    { encoding: 'utf8', timeout: 10_000 },
  );
  if (result.error) {
    throw new SandboxUnavailableError(`bubblewrap is not installed: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const detail = (result.stderr || '').trim().slice(0, 300);
    throw new SandboxUnavailableError(
      /mount proc/i.test(detail)
        ? `bubblewrap cannot mount /proc in this pod (${detail}). The pod needs security_opt systempaths=unconfined.`
        : `bubblewrap cannot start a sandbox in this pod: ${detail}`,
    );
  }
}

/** A value inside a single-quoted sh word. */
export const shQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;
