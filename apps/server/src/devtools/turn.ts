import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FIRST_APP_PORT, MAX_APPS } from './appConfig.js';
import { miseShimEnv, shimsDir, type MiseOptions } from './runtimes.js';
import { bwrapArgs, nodeDirs, RUN_DIR } from './sandbox.js';

/**
 * What a turn of Claude gets to test the project (F7): the `devpod` MCP server (apps) and,
 * when configured, the `browser` one (Playwright in a network-less sandbox). Each turn has
 * its own folder for the app sockets, removed when the turn ends.
 */
export interface BrowserOptions {
  /** cli.js of @playwright/mcp. */
  playwrightMcp: string;
  /** PLAYWRIGHT_BROWSERS_PATH with Chromium. */
  browsersPath: string;
}

export interface DevToolsOptions {
  /** PATH for the apps (mise shims first). */
  path?: string;
  /** Read-only folders apps and the browser need (mise's runtimes). */
  readOnly?: readonly string[];
  /** Extra environment for the apps (mise's settings). */
  env?: Record<string, string>;
  browser?: BrowserOptions;
  /** Runtimes per project (F7-04): mise's shims go first in PATH and its runtimes are visible. */
  mise?: MiseOptions;
  /** Folder for the turn folders (a short path: unix socket paths are limited). */
  tmp?: string;
}

export interface TurnTools {
  /** Extra arguments for `claude -p`. */
  args: string[];
  /** Extra environment for `claude` (mise's settings). */
  env: Record<string, string>;
  /** Folders that go first in the PATH of `claude` (mise's shims). */
  pathPrefix: string[];
  /** Removes the turn folder; called when the CLI has exited. */
  cleanup(): void;
}

export interface DevTools {
  prepare(projectDir: string): TurnTools;
}

/** The MCP entry of this build: compiled in the image, TypeScript under tsx in development. */
function devpodServerCommand(): string[] {
  const js = fileURLToPath(new URL('../mcp/devpod.js', import.meta.url));
  if (import.meta.url.endsWith('.ts')) {
    // MCP servers start in the project folder: tsx is resolved from here, not from there.
    const tsx = createRequire(import.meta.url).resolve('tsx/package.json');
    const loader = pathToFileURL(join(dirname(tsx), 'dist', 'loader.mjs')).href;
    return [process.execPath, '--import', loader, js.replace(/\.js$/, '.ts')];
  }
  return [process.execPath, js];
}

const DEFAULT_PATH = '/usr/local/bin:/usr/bin:/bin';

export const APP_PROMPT = `DevPod test tools: you can run this project's apps and check your changes before you finish.
- Apps are declared in devpod.json at the project root: {"apps": [{"name": "web", "cwd": "web", "command": "npm run dev -- --host 127.0.0.1 --port $PORT", "ready": "/"}]}. Create or fix it when needed (cwd is the repo folder in a workspace). Each app must listen on 127.0.0.1:$PORT; the others' URLs are in DEVPOD_APP_<NAME>_URL. Apps have no internet access.
- mcp__devpod__app_start starts them all and waits until they answer; app_logs shows their output, app_fetch sends an HTTP request (for APIs), app_stop stops them. They also stop when the turn ends.
- After changing a user interface or an HTTP API, start the app and verify the change. If you could not test something, say so plainly.`;

export const BROWSER_PROMPT = `- Browser: open the app's URL (http://127.0.0.1:4500...) with mcp__browser__browser_navigate, use browser_snapshot to read the page and browser_click / browser_type to use it, check mcp__browser__browser_console_messages for errors, and take a screenshot with mcp__browser__browser_take_screenshot so the user sees the result in the chat. The browser can only reach the project's apps.`;

/** The node_modules holding a package's file, when it is outside /usr (it must be visible in the sandbox). */
export function packageDirs(file: string): string[] {
  if (file.startsWith('/usr/')) return [];
  let dir = dirname(file);
  while (basename(dir) !== 'node_modules') {
    const parent = dirname(dir);
    if (parent === dir) return [dirname(file)];
    dir = parent;
  }
  return [dir];
}

export const RUNTIMES_PROMPT = `- Runtimes: if the project needs a specific version of node, python, go, java, rust, bun or deno, declare it in mise.toml ([tools] node = "20") or .tool-versions at the project root or in a repo folder. mcp__devpod__runtimes_install installs them (app_start does it too); then they are on PATH for you and for the apps.`;

export function createDevTools(options: DevToolsOptions = {}): DevTools {
  const nodes = nodeDirs();
  const { mise } = options;
  // A Node outside /usr (nvm in development) is mounted and goes first in PATH.
  const basePath = [...nodes.map((dir) => join(dir, 'bin')), options.path ?? DEFAULT_PATH].join(
    ':',
  );
  const readOnly = [...nodes, ...(options.readOnly ?? [])];
  // Apps see mise's runtimes and shims (and the mise binary the shims point to).
  const appPath = mise ? `${shimsDir(mise.dataDir)}:${basePath}` : basePath;
  const appReadOnly = mise
    ? [...readOnly, mise.dataDir, ...(mise.bin.startsWith('/usr/') ? [] : [dirname(mise.bin)])]
    : readOnly;
  return {
    prepare(projectDir) {
      const runDir = mkdtempSync(join(options.tmp ?? tmpdir(), 'devpod-turn-'));
      mkdirSync(join(runDir, 'logs'));
      // bwrap mounts it: it must exist before the first install.
      if (mise) mkdirSync(shimsDir(mise.dataDir), { recursive: true });
      const [command = process.execPath, ...prefix] = devpodServerCommand();
      const servers: Record<
        string,
        { command: string; args: string[]; env?: Record<string, string> }
      > = {
        devpod: {
          command,
          args: [
            ...prefix,
            '--project',
            projectDir,
            '--run',
            runDir,
            '--path',
            appPath,
            ...appReadOnly.flatMap((dir) => ['--ro', dir]),
            ...(mise ? ['--mise', mise.bin, '--mise-data', mise.dataDir] : []),
          ],
        },
      };
      const { browser } = options;
      if (browser) {
        mkdirSync(join(runDir, 'browser'));
        // Inside, 127.0.0.1:4500... are the apps' sockets: the only places it can reach.
        const bridges = Array.from({ length: MAX_APPS }, (_, i) => FIRST_APP_PORT + i)
          .map(
            (port) =>
              `socat TCP-LISTEN:${port},bind=127.0.0.1,fork,reuseaddr UNIX-CONNECT:${RUN_DIR}/${port}.sock 2>/dev/null &`,
          )
          .join(' ');
        servers['browser'] = {
          command: 'bwrap',
          args: [
            ...bwrapArgs({
              projectDir,
              runDir,
              cwd: projectDir,
              env: {
                PATH: basePath,
                HOME: '/tmp',
                TMPDIR: '/tmp',
                LANG: 'C.UTF-8',
                PLAYWRIGHT_BROWSERS_PATH: browser.browsersPath,
              },
              readOnly: [...readOnly, browser.browsersPath, ...packageDirs(browser.playwrightMcp)],
            }),
            'sh',
            '-c',
            `${bridges} exec node "$0" --browser chromium --headless --no-sandbox --isolated --output-dir ${RUN_DIR}/browser --image-responses allow --viewport-size 1280x800`,
            browser.playwrightMcp,
          ],
        };
      }
      const prompt = [
        APP_PROMPT,
        ...(mise ? [RUNTIMES_PROMPT] : []),
        ...(browser ? [BROWSER_PROMPT] : []),
      ].join('\n');
      return {
        args: [
          '--mcp-config',
          JSON.stringify({ mcpServers: servers }),
          '--strict-mcp-config',
          '--append-system-prompt',
          prompt,
        ],
        env: mise ? miseShimEnv(mise.dataDir, projectDir) : {},
        pathPrefix: mise ? [shimsDir(mise.dataDir)] : [],
        cleanup: () => rmSync(runDir, { recursive: true, force: true }),
      };
    },
  };
}
