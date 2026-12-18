import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import {
  connectorInputSchema,
  type ConnectorInputRaw,
  type CurrentUser,
  type StreamEvent,
} from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createRunner } from '../src/agent/runner.js';
import type { Auth } from '../src/auth/index.js';
import { createUserStore, type UserStore } from '../src/auth/users.js';
import { probeMcpServer, findResponse } from '../src/connectors/probe.js';
import {
  ATLASSIAN_MCP_URL,
  createConnectorStore,
  mcpServerOf,
  type ConnectorStore,
  type McpServerConfig,
} from '../src/connectors/store.js';
import { Vault } from '../src/credentials/vault.js';
import type { Database } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import type { ProjectService } from '../src/projects/service.js';

const JIRA_TOKEN = 'ATATT3xFfGF0-jira-token-SECRET';
const APP_PASSWORD = 'abcd efgh ijkl mnop';
const FAKE_MCP = join(import.meta.dirname, 'fixtures', 'fake-mcp.mjs');
const FAKE_CLAUDE = join(import.meta.dirname, 'helpers', 'fake-claude.mjs');

const parse = (input: ConnectorInputRaw) => connectorInputSchema.parse(input);
const jira = (name?: string) =>
  parse({
    template: 'jira',
    email: 'Ana@Example.com',
    apiToken: JIRA_TOKEN,
    ...(name ? { name } : {}),
  });
const gmail = (allowedRecipients: string[] = []) =>
  parse({
    template: 'gmail',
    email: 'ana@gmail.com',
    appPassword: APP_PASSWORD,
    allowedRecipients,
  });

let db: Database;
let users: UserStore;
let store: ConnectorStore;
let jefa: CurrentUser;
let ana: CurrentUser;
let dir: string;

beforeEach(() => {
  db = new BetterSqlite3(':memory:');
  db.pragma('foreign_keys = ON');
  migrate(db);
  users = createUserStore(db, ['jefa@example.com']);
  const anaRow = users.add('ana@example.com', 'member');
  jefa = users.byEmail('jefa@example.com') as CurrentUser;
  ana = users.get(anaRow.id) as CurrentUser;
  store = createConnectorStore(db, new Vault(randomBytes(32)));
  dir = mkdtempSync(join(tmpdir(), 'devpod-connectors-'));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('connector inputs', () => {
  it('cleans a Gmail app password and refuses bad names and variables', () => {
    const parsed = gmail();
    expect(parsed.template === 'gmail' && parsed.appPassword).toBe('abcdefghijklmnop');
    expect(
      connectorInputSchema.safeParse({
        template: 'gmail',
        email: 'a@gmail.com',
        appPassword: 'short',
      }).success,
    ).toBe(false);
    for (const name of ['devpod', 'browser', 'Jira', 'j', '1jira', 'ji ra']) {
      expect(connectorInputSchema.safeParse({ ...jira(), name }).success).toBe(false);
    }
    for (const name of ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'PATH', 'LD_PRELOAD']) {
      expect(
        connectorInputSchema.safeParse({
          template: 'command',
          name: 'tool',
          command: 'x',
          env: [{ name, value: 'v' }],
        }).success,
      ).toBe(false);
    }
    expect(
      connectorInputSchema.safeParse({
        template: 'http',
        name: 'api',
        url: 'https://x.example.com/mcp',
        headers: [{ name: 'Authorization', value: 'Bearer a\r\nX-Evil: 1' }],
      }).success,
    ).toBe(false);
    expect(
      connectorInputSchema.safeParse({ template: 'http', name: 'api', url: 'ftp://x.example.com' })
        .success,
    ).toBe(false);
  });
});

describe('connector store', () => {
  it('keeps secrets encrypted and shows only what is not secret', () => {
    const added = store.add(ana.id, false, jira());
    expect(added).toMatchObject({
      name: 'jira',
      template: 'jira',
      summary: 'ana@example.com',
      enabled: true,
    });
    const raw = db.prepare('SELECT * FROM connectors').all();
    expect(JSON.stringify(raw)).not.toContain('jira-token');
    expect(Buffer.concat([(raw[0] as { ciphertext: Buffer }).ciphertext]).toString()).not.toContain(
      'jira-token',
    );
    expect(JSON.stringify(store.list(ana.id))).not.toContain('jira-token');
    expect(store.list(jefa.id)).toEqual([]);
  });

  it('refuses a repeated name, URL and command connectors for members, and other people’s', () => {
    store.add(ana.id, false, jira());
    expect(() => store.add(ana.id, false, jira())).toThrow(
      expect.objectContaining({ code: 'connector_exists' }),
    );
    // The same name is fine for another person.
    expect(store.add(jefa.id, true, jira()).name).toBe('jira');
    const http = parse({ template: 'http', name: 'api', url: 'https://mcp.example.com/mcp' });
    expect(() => store.add(ana.id, false, http)).toThrow(
      expect.objectContaining({ code: 'admin_only_template' }),
    );
    const mine = store.list(jefa.id)[0]?.id ?? '';
    expect(() => store.setEnabled(ana.id, mine, false)).toThrow(
      expect.objectContaining({ code: 'connector_not_found' }),
    );
    expect(() => store.remove(ana.id, mine)).toThrow(
      expect.objectContaining({ code: 'connector_not_found' }),
    );
  });

  it('builds the turn: Jira with Basic auth, Gmail by IMAP, only enabled ones', () => {
    store.add(ana.id, false, jira());
    const mail = store.add(ana.id, false, gmail());
    const turn = store.forTurn(ana.id, false, dir);
    expect(turn.servers['jira']).toEqual({
      type: 'http',
      url: ATLASSIAN_MCP_URL,
      headers: {
        Authorization: `Basic ${Buffer.from(`ana@example.com:${JIRA_TOKEN}`).toString('base64')}`,
      },
    });
    const gmailServer = turn.servers['gmail'];
    expect(gmailServer).toMatchObject({
      type: 'stdio',
      command: 'mcp-email-server',
      args: ['stdio'],
    });
    const env = gmailServer?.type === 'stdio' ? gmailServer.env : {};
    expect(env).toMatchObject({
      MCP_EMAIL_SERVER_EMAIL_ADDRESS: 'ana@gmail.com',
      MCP_EMAIL_SERVER_PASSWORD: 'abcdefghijklmnop',
      MCP_EMAIL_SERVER_IMAP_HOST: 'imap.gmail.com',
      MCP_EMAIL_SERVER_ALLOWED_MUTATIONS: 'draft,organize',
      MCP_EMAIL_SERVER_ALLOWED_RECIPIENTS: '',
      MCP_EMAIL_SERVER_CONFIG_PATH: join(dir, 'gmail', 'config.toml'),
    });
    // Without recipients it cannot send: no SMTP at all.
    expect(env).not.toHaveProperty('MCP_EMAIL_SERVER_SMTP_HOST');
    expect(turn.secrets).toEqual(expect.arrayContaining([JIRA_TOKEN, 'abcdefghijklmnop']));
    // Deleting mail, raw IMAP commands and writing files in the pod are denied in the turn.
    expect(turn.deny).toEqual([
      'mcp__gmail__delete_emails',
      'mcp__gmail__email_command',
      'mcp__gmail__download_attachment',
    ]);

    store.setEnabled(ana.id, mail.id, false);
    expect(Object.keys(store.forTurn(ana.id, false, dir).servers)).toEqual(['jira']);
    expect(store.forTurn(jefa.id, true, dir).servers).toEqual({});
  });

  it('lets Gmail send only to the allowed recipients', () => {
    const server = mcpServerOf(gmail(['*@empresa.cl', 'jefa@example.com']), dir);
    expect(server.type === 'stdio' && server.env).toMatchObject({
      MCP_EMAIL_SERVER_ALLOWED_MUTATIONS: 'draft,organize,send',
      MCP_EMAIL_SERVER_ALLOWED_RECIPIENTS: '*@empresa.cl,jefa@example.com',
      MCP_EMAIL_SERVER_SMTP_HOST: 'smtp.gmail.com',
      MCP_EMAIL_SERVER_SMTP_PORT: '465',
    });
  });

  it('a former admin keeps URL and command connectors, but turns skip them', () => {
    store.add(jefa.id, true, parse({ template: 'command', name: 'tool', command: 'node' }));
    store.add(jefa.id, true, jira());
    expect(Object.keys(store.forTurn(jefa.id, true, dir).servers).sort()).toEqual(['jira', 'tool']);
    expect(Object.keys(store.forTurn(jefa.id, false, dir).servers)).toEqual(['jira']);
  });

  it('goes away with its person', () => {
    store.add(ana.id, false, jira());
    users.remove(ana.id, jefa.id);
    expect(db.prepare('SELECT COUNT(*) AS n FROM connectors').get()).toEqual({ n: 0 });
  });
});

describe('probe', () => {
  const http = (url = 'https://mcp.example.com/mcp'): McpServerConfig => ({
    type: 'http',
    url,
    headers: { Authorization: 'Bearer secret-token' },
  });

  it('initializes over HTTP (event stream) and lists the tools', async () => {
    const seen: { headers: Record<string, string>; body: { method: string } }[] = [];
    const fetchFake = ((_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { id?: number; method: string };
      seen.push({ headers: init.headers as Record<string, string>, body });
      const sse = (result: unknown) =>
        new Response(
          `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result })}\n\n`,
          {
            headers: { 'content-type': 'text/event-stream', 'mcp-session-id': 'sess-1' },
          },
        );
      if (body.method === 'initialize')
        return Promise.resolve(sse({ protocolVersion: '2025-06-18' }));
      if (body.method === 'tools/list') {
        return Promise.resolve(
          sse({ tools: [{ name: 'searchJiraIssuesUsingJql' }, { name: 'getJiraIssue' }] }),
        );
      }
      return Promise.resolve(new Response(null, { status: 202 }));
    }) as typeof fetch;
    const probe = await probeMcpServer(http(), { fetch: fetchFake });
    expect(probe).toEqual({
      ok: true,
      tools: ['searchJiraIssuesUsingJql', 'getJiraIssue'],
      message: 'Conectado: ofrece 2 herramientas.',
    });
    expect(seen.map(({ body }) => body.method)).toEqual([
      'initialize',
      'notifications/initialized',
      'tools/list',
    ]);
    expect(seen[0]?.headers['Authorization']).toBe('Bearer secret-token');
    expect(seen[2]?.headers['mcp-session-id']).toBe('sess-1');
  });

  it('says when the credentials are refused or the service is not MCP, without secrets', async () => {
    const answer = (response: Response) =>
      (() => Promise.resolve(response)) as unknown as typeof fetch;
    const refused = await probeMcpServer(http(), {
      fetch: answer(new Response('no', { status: 401 })),
    });
    expect(refused).toEqual({
      ok: false,
      tools: [],
      message: 'El servicio rechazó las credenciales (401).',
    });
    // A connector that knows what to check says so instead (Atlassian v2 answers 401).
    const explained = await probeMcpServer(http(), {
      fetch: answer(new Response('no', { status: 401 })),
      check: { tool: 'atlassianUserInfo', arguments: {}, failure: 'Revisa el token.' },
    });
    expect(explained).toEqual({ ok: false, tools: [], message: 'Revisa el token.' });
    const html = await probeMcpServer(http(), {
      fetch: answer(new Response('<html>', { headers: { 'content-type': 'text/html' } })),
    });
    expect(html.message).toBe('El servicio respondió, pero no como un servidor MCP.');
    const down = await probeMcpServer(http('https://user@x.example.com/mcp?key=secret-in-url'), {
      fetch: (() => Promise.reject(new TypeError('fetch failed secret-in-url'))) as typeof fetch,
    });
    expect(down).toEqual({ ok: false, tools: [], message: 'No se pudo conectar con el servicio.' });
  });

  it('reads JSON-RPC answers from JSON and from events', () => {
    expect(findResponse('{"jsonrpc":"2.0","id":2,"result":{}}', 'application/json', 2)).toEqual({
      jsonrpc: '2.0',
      id: 2,
      result: {},
    });
    expect(
      findResponse('data: {"id":1}\n\ndata: {"id":2,"result":1}\n\n', 'text/event-stream', 2),
    ).toEqual({
      id: 2,
      result: 1,
    });
    expect(findResponse('nope', 'application/json', 1)).toBeNull();
  });

  const stdio = (mode: string): McpServerConfig => ({
    type: 'stdio',
    command: process.execPath,
    args: [FAKE_MCP],
    env: { FAKE_MCP_MODE: mode, FAKE_MCP_TOOLS: 'list_emails_metadata,send_email' },
  });

  it('starts a local command and lists its tools', async () => {
    expect(await probeMcpServer(stdio('ok'), { env: { PATH: process.env['PATH'] } })).toEqual({
      ok: true,
      tools: ['list_emails_metadata', 'send_email'],
      message: 'Conectado: ofrece 2 herramientas.',
    });
  });

  it('calls the check tool when there is one: a refused login is a failure', async () => {
    const check = { tool: 'list_mailboxes', arguments: {}, failure: 'No pudo entrar al correo.' };
    expect(await probeMcpServer(stdio('ok'), { check })).toMatchObject({ ok: true });
    expect(await probeMcpServer(stdio('badlogin'), { check })).toEqual({
      ok: false,
      tools: [],
      message: 'No pudo entrar al correo.',
    });
    // Without a check the same server looks fine: listing tools needs no login.
    expect(await probeMcpServer(stdio('badlogin'))).toMatchObject({ ok: true });
  });

  it('reports a command that is missing, exits, refuses or never answers', async () => {
    const missing = await probeMcpServer({
      type: 'stdio',
      command: 'no-such-mcp-xyz',
      args: [],
      env: {},
    });
    expect(missing.message).toBe('No se encontró el comando en el pod.');
    expect((await probeMcpServer(stdio('exit'))).message).toBe(
      'El comando terminó (código 3) antes de responder.',
    );
    expect((await probeMcpServer(stdio('refuse'))).message).toBe(
      'El comando respondió, pero no aceptó iniciar la conexión.',
    );
    expect((await probeMcpServer(stdio('silent'), { stdioTimeoutMs: 300 })).message).toBe(
      'El comando no respondió a tiempo.',
    );
  });
});

describe('/api/connectors', () => {
  const projects: ProjectService = {
    list: () => [],
    get: () => undefined,
    create: () => Promise.reject(new Error('not used')),
    removeFailed: () => Promise.reject(new Error('not used')),
    purge: () => Promise.reject(new Error('not used')),
    remove: () => Promise.reject(new Error('not used')),
    update: () => Promise.reject(new Error('not used')),
    archive: () => {
      throw new Error('not used');
    },
  };
  let app: FastifyInstance;
  let probed: McpServerConfig[];
  let checks: (string | undefined)[];

  beforeEach(async () => {
    probed = [];
    checks = [];
    // The cookie names who asks: enough for routes that only need a person.
    const auth: Auth = {
      modes: ['email'],
      password: null,
      email: null,
      users,
      gate: () => Promise.resolve(true),
      authenticate: (headers) =>
        Promise.resolve(
          headers.cookie === 'who=jefa' ? jefa : headers.cookie === 'who=ana' ? ana : null,
        ),
      logout: () => undefined,
      onRevoke: () => () => undefined,
      revoked: () => undefined,
    };
    app = buildApp({
      auth,
      projects,
      connectors: {
        store,
        privateDir: dir,
        probe: (server, _env, check) => {
          probed.push(server);
          checks.push(check?.tool);
          return Promise.resolve({
            ok: true,
            tools: ['x'],
            message: 'Conectado: ofrece 1 herramienta.',
          });
        },
      },
    });
    await app.ready();
  });
  afterEach(() => app.close());

  const as = (
    who: 'jefa' | 'ana' | null,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    payload?: object,
  ) =>
    app.inject({
      method,
      url,
      headers: who ? { cookie: `who=${who}` } : {},
      ...(payload ? { payload } : {}),
    });

  it('each person adds, lists, turns off, probes and removes only their own', async () => {
    expect((await as(null, 'GET', '/api/connectors')).statusCode).toBe(401);
    const added = await as('ana', 'POST', '/api/connectors', {
      template: 'jira',
      email: 'ana@example.com',
      apiToken: JIRA_TOKEN,
    });
    expect(added.statusCode).toBe(201);
    expect(added.body).not.toContain('jira-token');
    const id = (added.json() as { id: string }).id;

    const list = await as('ana', 'GET', '/api/connectors');
    expect(list.json()).toEqual([expect.objectContaining({ id, name: 'jira', enabled: true })]);
    expect(list.body).not.toContain('jira-token');
    expect((await as('jefa', 'GET', '/api/connectors')).json()).toEqual([]);

    // Someone else's connector does not exist for jefa, even as an admin.
    expect(
      (await as('jefa', 'PATCH', `/api/connectors/${id}`, { enabled: false })).statusCode,
    ).toBe(404);
    expect((await as('jefa', 'POST', `/api/connectors/${id}/probe`)).statusCode).toBe(404);
    expect((await as('jefa', 'DELETE', `/api/connectors/${id}`)).statusCode).toBe(404);

    const off = await as('ana', 'PATCH', `/api/connectors/${id}`, { enabled: false });
    expect(off.json()).toMatchObject({ enabled: false });

    const probe = await as('ana', 'POST', `/api/connectors/${id}/probe`);
    expect(probe.json()).toMatchObject({ ok: true });
    expect(probed[0]).toMatchObject({ type: 'http', url: ATLASSIAN_MCP_URL });
    // Connecting proves nothing for these two: each probe also calls a tool that logs in.
    expect(checks).toEqual(['atlassianUserInfo']);
    const mail = await as('ana', 'POST', '/api/connectors', {
      template: 'gmail',
      email: 'ana@gmail.com',
      appPassword: APP_PASSWORD,
    });
    await as('ana', 'POST', `/api/connectors/${(mail.json() as { id: string }).id}/probe`);
    expect(checks).toEqual(['atlassianUserInfo', 'list_mailboxes']);
    await as('ana', 'DELETE', `/api/connectors/${(mail.json() as { id: string }).id}`);
    // The probe's private folder is gone.
    expect(readdirSync(dir)).toEqual([]);

    expect((await as('ana', 'DELETE', `/api/connectors/${id}`)).statusCode).toBe(204);
    expect((await as('ana', 'GET', '/api/connectors')).json()).toEqual([]);
  });

  it('only admins add a connector by URL or by command; bad input is a 400', async () => {
    const http = { template: 'http', name: 'linear', url: 'https://mcp.linear.app/mcp' };
    const refused = await as('ana', 'POST', '/api/connectors', http);
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ error: 'admin_only_template' });
    expect((await as('jefa', 'POST', '/api/connectors', http)).statusCode).toBe(201);
    const bad = await as('ana', 'POST', '/api/connectors', { template: 'gmail', email: 'x' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ error: 'invalid_input', field: 'email' });
    expect((await as('ana', 'POST', '/api/connectors', { template: 'slack' })).statusCode).toBe(
      400,
    );
  });
});

describe('connectors in a turn', () => {
  it('passes them in a private file with their tools allowed, removes it and hides secrets', async () => {
    store.add(ana.id, false, jira());
    store.add(ana.id, false, gmail());
    const privateDir = join(dir, 'private');
    const projectDir = join(dir, 'project');
    const { mkdirSync, readFileSync } = await import('node:fs');
    mkdirSync(projectDir);
    const runner = createRunner({
      command: [process.execPath, FAKE_CLAUDE],
      env: { PATH: process.env['PATH'] },
      privateDir,
    });
    const run = async (prompt: string) => {
      const events: StreamEvent[] = [];
      const handle = runner.runTurn({
        projectDir,
        prompt,
        onEvent: (event) => events.push(event),
        connectors: (turnDir) => store.forTurn(ana.id, false, turnDir),
      });
      return handle.done;
    };

    const outcome = await run('replay:explain-repo.jsonl');
    expect(outcome.status).toBe('completed');
    const call = JSON.parse(readFileSync(join(projectDir, '.fake-claude.json'), 'utf8')) as {
      argv: string[];
      mcp: { file: string; config: { mcpServers: Record<string, McpServerConfig> } }[];
    };
    expect(call.argv).toContain('--strict-mcp-config');
    // The token is never in argv: only the file's path.
    expect(JSON.stringify(call.argv)).not.toContain('jira-token');
    expect(call.mcp).toHaveLength(1);
    expect(call.mcp[0]?.file.startsWith(privateDir)).toBe(true);
    expect(Object.keys(call.mcp[0]?.config.mcpServers ?? {})).toEqual(['jira', 'gmail']);
    const settings = JSON.parse(call.argv[call.argv.indexOf('--settings') + 1] ?? '{}') as {
      permissions?: { allow?: string[]; deny?: string[] };
    };
    expect(settings.permissions?.allow).toEqual(['mcp__jira', 'mcp__gmail']);
    expect(settings.permissions?.deny).toContain('mcp__gmail__delete_emails');
    // The turn's folder is removed when the CLI exits.
    expect(existsSync(call.mcp[0]?.file ?? '')).toBe(false);
    expect(readdirSync(privateDir)).toEqual([]);

    const leaked = await run('leak-mcp');
    expect(leaked.status).toBe('failed');
    expect(leaked.stderr).toContain('[redacted]');
    expect(leaked.stderr).not.toContain('jira-token');
    expect(leaked.stderr).not.toContain('abcdefghijklmnop');
    expect(leaked.stderr).not.toContain(
      Buffer.from(`ana@example.com:${JIRA_TOKEN}`).toString('base64'),
    );
  });

  it('adds nothing when the person has no connectors', async () => {
    const projectDir = join(dir, 'project');
    const { mkdirSync, readFileSync } = await import('node:fs');
    mkdirSync(projectDir);
    const runner = createRunner({
      command: [process.execPath, FAKE_CLAUDE],
      env: { PATH: process.env['PATH'] },
      privateDir: join(dir, 'private'),
    });
    await runner.runTurn({
      projectDir,
      prompt: 'replay:explain-repo.jsonl',
      onEvent: () => undefined,
      connectors: (turnDir) => store.forTurn(ana.id, false, turnDir),
    }).done;
    const call = JSON.parse(readFileSync(join(projectDir, '.fake-claude.json'), 'utf8')) as {
      argv: string[];
    };
    expect(call.argv).not.toContain('--mcp-config');
    expect(call.argv[call.argv.indexOf('--settings') + 1]).not.toContain('permissions');
  });
});
