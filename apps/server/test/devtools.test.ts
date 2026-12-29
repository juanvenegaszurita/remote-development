import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appUrlVar, loadAppConfig } from '../src/devtools/appConfig.js';
import { AppSupervisor, launcherScript } from '../src/devtools/apps.js';
import { checkSandbox, nodeDirs } from '../src/devtools/sandbox.js';
import { packageDirs } from '../src/devtools/turn.js';

let canSandbox = true;
try {
  checkSandbox();
  // The sandbox script turns each app's port into a socket with socat. Without it (the
  // runners of GitHub do not have it) the app never answers and the test only times out.
  if (spawnSync('socat', ['-V'], { stdio: 'ignore' }).status !== 0) canSandbox = false;
} catch {
  canSandbox = false;
}

let base: string;
let project: string;
let run: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'devpod-devtools-'));
  project = join(base, 'projects', 'tienda');
  run = join(base, 'run');
  mkdirSync(project, { recursive: true });
  mkdirSync(run);
  // Something private next to the projects, like /workspace/data.
  mkdirSync(join(base, 'data'));
  writeFileSync(join(base, 'data', 'secret.txt'), 'MASTER');
});

afterEach(() => rmSync(base, { recursive: true, force: true }));

const config = (value: unknown) =>
  writeFileSync(join(project, 'devpod.json'), JSON.stringify(value));

/** A web app that reports what it can see from inside the sandbox. */
const SERVER = `
const http = require('http');
const fs = require('fs');
http.createServer(async (req, res) => {
  let net = 'offline';
  try { await fetch('https://example.com', { signal: AbortSignal.timeout(1500) }); net = 'ONLINE'; } catch {}
  let secret = 'hidden';
  try { fs.readFileSync(process.argv[2]); secret = 'READ'; } catch {}
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ path: req.url, net, secret, env: process.env, cwd: process.cwd() }));
}).listen(Number(process.env.PORT), '127.0.0.1');
`;

describe('devpod.json', () => {
  it('gives each app its port and keeps folders inside the project', async () => {
    mkdirSync(join(project, 'web'));
    config({
      apps: [
        { name: 'api', command: 'node api.js' },
        { name: 'web', cwd: 'web', command: 'npm run dev', ready: '/health', env: { MODE: 'x' } },
      ],
    });
    const apps = await loadAppConfig(project);
    expect(apps.map((a) => [a.name, a.port, a.dir.endsWith('/web'), a.ready])).toEqual([
      ['api', 4500, false, '/'],
      ['web', 4501, true, '/health'],
    ]);
    expect(appUrlVar('web-api')).toBe('DEVPOD_APP_WEB_API_URL');

    config({ apps: [{ name: 'x', cwd: '..', command: 'true' }] });
    await expect(loadAppConfig(project)).rejects.toThrow(/outside the project/);
    config({ apps: [{ name: 'x', command: 'true', env: { PATH: '/evil' } }] });
    await expect(loadAppConfig(project)).rejects.toThrow(/env/);
    config({ apps: [{ name: 'Bad Name', command: 'true' }] });
    await expect(loadAppConfig(project)).rejects.toThrow(/apps\.0\.name/);
    rmSync(join(project, 'devpod.json'));
    await expect(loadAppConfig(project)).rejects.toThrow(/devpod\.json not found/);
  });

  it('quotes every value of the launcher script', () => {
    const script = launcherScript([
      {
        name: 'web',
        dir: "/p/it's",
        command: "echo 'hi' && npm run dev",
        ready: '/',
        readyTimeoutMs: 1000,
        port: 4500,
        env: { NOTE: "a'b $(rm -rf /)" },
      },
    ]);
    expect(script).toContain(`cd '/p/it'\\''s'`);
    expect(script).toContain(`NOTE='a'\\''b $(rm -rf /)'`);
    expect(script).toContain(`PORT='4500'`);
    expect(script).toContain(`sh -c 'echo '\\''hi'\\'' && npm run dev'`);
  });
});

describe.skipIf(!canSandbox)('apps in the sandbox', () => {
  const supervisor = () =>
    new AppSupervisor({
      projectDir: project,
      runDir: run,
      path: `${nodeDirs()
        .map((d) => `${d}/bin`)
        .join(':')}:/usr/local/bin:/usr/bin:/bin`,
      readOnly: nodeDirs(),
      pollMs: 100,
    });

  it('starts the app offline, without the pod secrets, reachable only by its socket', async () => {
    writeFileSync(join(project, 'server.js'), SERVER);
    config({
      apps: [{ name: 'web', command: `node server.js ${join(base, 'data', 'secret.txt')}` }],
    });
    process.env['DEVPOD_TEST_SECRET'] = 'leak';
    const apps = supervisor();
    try {
      const [state] = await apps.start();
      expect(state).toMatchObject({ name: 'web', status: 'ready', url: 'http://127.0.0.1:4500' });
      const res = await apps.fetch('web', { path: '/hola' });
      expect(res.status).toBe(200);
      const seen = JSON.parse(res.body) as {
        path: string;
        net: string;
        secret: string;
        env: Record<string, string>;
        cwd: string;
      };
      expect(seen.path).toBe('/hola');
      expect(seen.net).toBe('offline');
      expect(seen.secret).toBe('hidden');
      expect(seen.cwd).toBe(project);
      expect(seen.env['DEVPOD_TEST_SECRET']).toBeUndefined();
      expect(seen.env['PORT']).toBe('4500');
      expect(seen.env['DEVPOD_APP_WEB_URL']).toBe('http://127.0.0.1:4500');
      // The port does not exist in the pod's own network.
      const open = await new Promise<boolean>((resolve) => {
        const socket = createConnection({ host: '127.0.0.1', port: 4500 });
        socket.on('connect', () => {
          socket.destroy();
          resolve(true);
        });
        socket.on('error', () => resolve(false));
      });
      expect(open).toBe(false);
      await apps.stop();
      expect((await apps.status())[0]?.status).toBe('stopped');
    } finally {
      delete process.env['DEVPOD_TEST_SECRET'];
      apps.kill();
    }
  });

  it('reports an app that exits, with its log', async () => {
    config({ apps: [{ name: 'api', command: 'echo "boom: missing module" >&2; exit 3' }] });
    const apps = supervisor();
    try {
      const [state] = await apps.start();
      expect(state).toMatchObject({ status: 'exited', exitCode: 3 });
      expect(await apps.logs('api')).toContain('boom: missing module');
      await expect(apps.logs('nope')).rejects.toThrow(/no app named/);
    } finally {
      apps.kill();
    }
  });

  it('the MCP server lists its tools and starts the apps', async () => {
    writeFileSync(join(project, 'server.js'), SERVER);
    config({ apps: [{ name: 'web', command: 'node server.js /nope' }] });
    const child = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        join(import.meta.dirname, '../src/mcp/devpod.ts'),
        '--project',
        project,
        '--run',
        run,
        '--path',
        `${nodeDirs()
          .map((d) => `${d}/bin`)
          .join(':')}:/usr/bin:/bin`,
      ],
      { stdio: ['pipe', 'pipe', 'pipe'], cwd: join(import.meta.dirname, '..') },
    );
    const answers = new Map<number, (value: Record<string, unknown>) => void>();
    let buffer = '';
    child.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString();
      let i: number;
      while ((i = buffer.indexOf('\n')) >= 0) {
        const message = JSON.parse(buffer.slice(0, i)) as {
          id: number;
          result: Record<string, unknown>;
        };
        buffer = buffer.slice(i + 1);
        answers.get(message.id)?.(message.result);
      }
    });
    let next = 0;
    const call = (method: string, params: object) =>
      new Promise<Record<string, unknown>>((resolve) => {
        next += 1;
        answers.set(next, resolve);
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: next, method, params })}\n`);
      });
    const text = (result: Record<string, unknown>) =>
      (result['content'] as { text: string }[])[0]?.text ?? '';
    try {
      const init = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
      expect(init['serverInfo']).toMatchObject({ name: 'devpod' });
      const list = await call('tools/list', {});
      expect((list['tools'] as { name: string }[]).map((t) => t.name)).toEqual([
        'app_start',
        'runtimes_install',
        'app_status',
        'app_logs',
        'app_fetch',
        'app_stop',
      ]);
      // Without --mise, nothing to install and app_start says nothing about runtimes.
      expect(text(await call('tools/call', { name: 'runtimes_install', arguments: {} }))).toBe(
        'Runtimes per project are not enabled in this pod.',
      );
      expect(text(await call('tools/call', { name: 'app_start', arguments: {} }))).toContain(
        '- web: ready at http://127.0.0.1:4500',
      );
      const fetched = text(
        await call('tools/call', { name: 'app_fetch', arguments: { app: 'web', path: '/x' } }),
      );
      expect(fetched).toMatch(/^HTTP 200\ncontent-type: application\/json/);
      const bad = await call('tools/call', {
        name: 'app_fetch',
        arguments: { app: 'web', path: 'x' },
      });
      expect(bad['isError']).toBe(true);
    } finally {
      child.stdin.end();
      await new Promise((resolve) => child.on('exit', resolve));
    }
  }, 30_000);
});

describe('packages visible in the browser sandbox', () => {
  it('mounts the node_modules that holds the Playwright MCP, unless it is under /usr', () => {
    expect(packageDirs('/usr/local/lib/node_modules/@playwright/mcp/cli.js')).toEqual([]);
    expect(packageDirs('/home/me/tools/node_modules/@playwright/mcp/cli.js')).toEqual([
      '/home/me/tools/node_modules',
    ]);
    expect(packageDirs('/opt/pw/cli.js')).toEqual(['/opt/pw']);
  });
});
