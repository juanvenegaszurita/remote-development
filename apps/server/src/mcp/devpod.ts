import { realpathSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { AppSupervisor, type AppState } from '../devtools/apps.js';
import { nodeDirs } from '../devtools/sandbox.js';
import { serveMcp, stringArg, type McpTool } from './stdio.js';

/**
 * The `devpod` MCP server of a turn (F7): starts the project's apps (devpod.json) in a
 * network-less sandbox and lets Claude ask them. Launched by the runner with
 *   node dist/mcp/devpod.js --project <dir> --run <dir of the turn> [--path <PATH>] [--ro <dir>]...
 */
const { values } = parseArgs({
  options: {
    project: { type: 'string' },
    run: { type: 'string' },
    path: { type: 'string' },
    ro: { type: 'string', multiple: true },
    bwrap: { type: 'string' },
  },
});
if (!values.project || !values.run) {
  process.stderr.write('usage: devpod.js --project <dir> --run <dir>\n');
  process.exit(2);
}

const apps = new AppSupervisor({
  projectDir: realpathSync(values.project),
  runDir: realpathSync(values.run),
  path: values.path ?? '/usr/local/bin:/usr/bin:/bin',
  readOnly: [...nodeDirs(), ...(values.ro ?? [])],
  ...(values.bwrap ? { bwrap: values.bwrap } : {}),
});

function describe(states: AppState[]): string {
  return states
    .map((s) => {
      const exit = s.exitCode !== null ? ` (exit code ${s.exitCode})` : '';
      return `- ${s.name}: ${s.status}${exit} at ${s.url}`;
    })
    .join('\n');
}

const tools: McpTool[] = [
  {
    name: 'app_start',
    description:
      'Start (or restart) every app declared in devpod.json at the project root and wait until each answers. Apps run in a sandbox without internet; each listens on 127.0.0.1:$PORT (4500, 4501...) and gets the other apps\' URLs in DEVPOD_APP_<NAME>_URL. Open the URLs with the browser tools. File format: {"apps": [{"name": "web", "cwd": "web", "command": "npm run dev -- --host 127.0.0.1 --port $PORT", "ready": "/"}]}.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run() {
      const states = await apps.start();
      let text = describe(states);
      for (const state of states.filter((s) => s.status !== 'ready')) {
        const log = await apps.logs(state.name, 40);
        text += `\n\nLast log lines of ${state.name}:\n${log || '(empty)'}`;
      }
      const sandbox = apps.sandboxError();
      if (sandbox && states.some((s) => s.status !== 'ready')) text += `\n\nSandbox: ${sandbox}`;
      return text;
    },
  },
  {
    name: 'app_status',
    description: 'State of the apps started with app_start.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run() {
      const states = await apps.status();
      return states.length ? describe(states) : 'No app was started in this turn.';
    },
  },
  {
    name: 'app_logs',
    description: 'Last lines of the output (stdout and stderr) of an app.',
    inputSchema: {
      type: 'object',
      properties: {
        app: { type: 'string', description: 'App name from devpod.json' },
        lines: { type: 'number', description: 'How many lines (default 100, max 1000)' },
      },
      required: ['app'],
      additionalProperties: false,
    },
    async run(args) {
      const lines = typeof args['lines'] === 'number' ? args['lines'] : 100;
      return (await apps.logs(stringArg(args, 'app') ?? '', lines)) || '(no output yet)';
    },
  },
  {
    name: 'app_fetch',
    description:
      'Send one HTTP request to a running app (to test an API) and get its status, headers and body (first 64 KB).',
    inputSchema: {
      type: 'object',
      properties: {
        app: { type: 'string' },
        method: { type: 'string', description: 'GET by default' },
        path: { type: 'string', description: 'Starts with /' },
        headers: { type: 'object', additionalProperties: { type: 'string' } },
        body: { type: 'string' },
      },
      required: ['app', 'path'],
      additionalProperties: false,
    },
    async run(args) {
      const path = stringArg(args, 'path') ?? '/';
      if (!path.startsWith('/')) throw new Error('path must start with /');
      const method = (stringArg(args, 'method', false) ?? 'GET').toUpperCase();
      if (!/^[A-Z]{1,10}$/.test(method)) throw new Error('invalid method');
      const headers: Record<string, string> = {};
      const raw = args['headers'];
      if (raw && typeof raw === 'object') {
        for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
          if (typeof v === 'string' && /^[A-Za-z0-9-]{1,100}$/.test(k)) headers[k] = v;
        }
      }
      const body = stringArg(args, 'body', false);
      const result = await apps.fetch(stringArg(args, 'app') ?? '', {
        method,
        path,
        headers,
        ...(body !== undefined ? { body } : {}),
      });
      const shown = Object.entries(result.headers)
        .filter(([k]) => /^(content-type|location|set-cookie|cache-control)$/i.test(k))
        .map(([k, v]) => `${k}: ${v}`)
        .join('\n');
      return `HTTP ${result.status}\n${shown}\n\n${result.body}${result.truncated ? '\n[truncated]' : ''}`;
    },
  },
  {
    name: 'app_stop',
    description: 'Stop every app. They also stop by themselves when the turn ends.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run() {
      await apps.stop();
      return 'Stopped.';
    },
  },
];

process.on('exit', () => apps.kill());
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
  process.on(signal, () => {
    apps.kill();
    process.exit(0);
  });
}
await serveMcp({ name: 'devpod', version: '1.0.0' }, tools);
apps.kill();
process.exit(0);
