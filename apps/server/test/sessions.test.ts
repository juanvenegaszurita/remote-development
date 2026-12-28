import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { messageDtoSchema, sessionDtoSchema, type MessageDto } from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TurnQueue } from '../src/agent/queue.js';
import { createRunner } from '../src/agent/runner.js';
import {
  createSessionService,
  SessionError,
  type SessionEvent,
  type SessionService,
} from '../src/agent/sessions.js';
import { buildApp } from '../src/app.js';
import { openAccess } from './helpers/auth.js';
import type { Database } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import { createProjectPaths } from '../src/projects/paths.js';
import type { ProjectService } from '../src/projects/service.js';

const FAKE = join(import.meta.dirname, 'helpers', 'fake-claude.mjs');

let root: string;
let db: Database;
let sessions: SessionService;

function addProject(id: string, slug: string, status = 'ready'): string {
  db.prepare(
    "INSERT INTO projects (id, slug, name, repo_url, status) VALUES (?, ?, ?, 'u', ?)",
  ).run(id, slug, slug, status);
  mkdirSync(join(root, slug), { recursive: true });
  return join(root, slug);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'devpod-sessions-'));
  db = new BetterSqlite3(':memory:');
  db.pragma('foreign_keys = ON');
  migrate(db);
  sessions = createSessionService({
    db,
    paths: createProjectPaths(root),
    runner: createRunner({ command: [process.execPath, FAKE], env: { PATH: process.env['PATH'] } }),
    queue: new TurnQueue(),
  });
  addProject('p1', 'alpha');
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const kinds = (messages: MessageDto[]) =>
  messages.map(
    (m) => `${m.role}:${m.content.kind}${m.content.kind === 'notice' ? `:${m.content.code}` : ''}`,
  );

const lastCallArgs = (slug: string): string[] =>
  (JSON.parse(readFileSync(join(root, slug, '.fake-claude.json'), 'utf8')) as { argv: string[] })
    .argv;

describe('connectors in a chat turn (F12)', () => {
  it('the sender gets their connectors, and one that did not connect is said in the chat', async () => {
    const asked: string[] = [];
    const withConnectors = createSessionService({
      db,
      paths: createProjectPaths(root),
      runner: createRunner({
        command: [process.execPath, FAKE],
        env: { PATH: process.env['PATH'] },
        privateDir: join(root, '.private'),
      }),
      queue: new TurnQueue(),
      connectors: (userId) => {
        asked.push(userId);
        return {
          servers: {
            jira: { type: 'http', url: 'https://mcp.example.com/mcp', headers: {} },
            'broken-mail': { type: 'stdio', command: 'nope', args: [], env: {} },
          },
          secrets: [],
          deny: [],
        };
      },
    });
    const { id } = withConnectors.create('p1');
    expect((await withConnectors.send(id, 'mcp-init', { userId: 'u1' }).done).status).toBe(
      'completed',
    );
    expect(asked).toEqual(['u1']);
    const notices = withConnectors
      .messages(id)
      .flatMap((m) => (m.content.kind === 'notice' ? [m.content] : []));
    expect(notices).toEqual([
      expect.objectContaining({ code: 'connector_failed', level: 'warning' }),
    ]);
    expect(notices[0]?.message).toContain('«broken-mail»');
    // The test tools' own servers are not connectors: never reported.
    expect(notices[0]?.message).not.toContain('devpod');

    // A turn nobody sent (merges, workflows, orchestrations) gets no connectors.
    await withConnectors.send(id, 'mcp-init').done;
    expect(asked).toEqual(['u1']);
    expect(lastCallArgs('alpha')).not.toContain('--mcp-config');
  });
});

describe('sessions', () => {
  it('creates sessions only in ready projects', () => {
    const session = sessionDtoSchema.parse(sessions.create('p1', 'Primera'));
    expect(session).toMatchObject({
      projectId: 'p1',
      title: 'Primera',
      status: 'idle',
      claudeSessionId: null,
    });
    addProject('p2', 'beta', 'creating');
    expect(() => sessions.create('p2')).toThrow(SessionError);
    expect(() => sessions.create('nope')).toThrow(/project not found/);
  });

  it('saves the session id of the first turn and resumes it: Claude remembers', async () => {
    const { id } = sessions.create('p1');
    const first = await sessions.send(id, 'memo:albaricoque').done;
    expect(first.status).toBe('completed');
    expect(lastCallArgs('alpha')).not.toContain('--resume');
    const claudeId = sessions.get(id)?.claudeSessionId;
    expect(claudeId).toBe(first.claudeSessionId);
    expect(claudeId).toMatch(/^[0-9a-f-]{36}$/);

    const second = await sessions.send(id, 'memo:pera').done;
    expect(lastCallArgs('alpha').slice(-2)).toEqual(['--resume', claudeId]);
    expect(second.result?.result).toBe('recuerdo: albaricoque');
    const third = await sessions.send(id, 'memo:uva').done;
    expect(third.result?.result).toBe('recuerdo: albaricoque, pera');
    expect(sessions.get(id)?.claudeSessionId).toBe(claudeId);
  });

  it('a message sent while the first turn runs resumes the id that turn produced', async () => {
    const { id } = sessions.create('p1');
    const first = sessions.send(id, 'memo:uno:300');
    const second = sessions.send(id, 'memo:dos');
    expect([first.position, second.position]).toEqual([0, 1]);
    const [a, b] = await Promise.all([first.done, second.done]);
    expect(b.claudeSessionId).toBe(a.claudeSessionId);
    expect(b.result?.result).toBe('recuerdo: uno');
  });

  it('two sessions of the same project keep separate conversations', async () => {
    const s1 = sessions.create('p1');
    const s2 = sessions.create('p1');
    await sessions.send(s1.id, 'memo:rojo').done;
    await sessions.send(s2.id, 'memo:azul').done;
    expect((await sessions.send(s1.id, 'memo:x').done).result?.result).toBe('recuerdo: rojo');
    expect((await sessions.send(s2.id, 'memo:y').done).result?.result).toBe('recuerdo: azul');
  });

  it('starts a new conversation when the stored one is gone, and says so', async () => {
    const { id } = sessions.create('p1');
    const gone = '0b0b0b0b-0000-4000-8000-000000000000';
    db.prepare('UPDATE sessions SET claude_session_id = ? WHERE id = ?').run(gone, id);
    const outcome = await sessions.send(id, 'memo:hola').done;
    expect(outcome.status).toBe('completed');
    expect(sessions.get(id)?.claudeSessionId).not.toBe(gone);
    expect(kinds(sessions.messages(id))).toEqual([
      'user:text',
      'system:notice:conversation_reset',
      'assistant:text',
      'system:turn_end',
    ]);
  });

  it('never resumes a stored id that is not a UUID', async () => {
    const { id } = sessions.create('p1');
    db.prepare("UPDATE sessions SET claude_session_id = '--x' WHERE id = ?").run(id);
    const outcome = await sessions.send(id, 'memo:hola').done;
    expect(outcome.status).toBe('completed');
    expect(lastCallArgs('alpha')).not.toContain('--resume');
  });

  it('stores the turn as chat history (real fixture)', async () => {
    const { id } = sessions.create('p1');
    await sessions.send(id, 'replay:explain-repo.jsonl').done;
    const history = sessions.messages(id);
    for (const message of history) expect(() => messageDtoSchema.parse(message)).not.toThrow();
    expect(kinds(history)).toEqual([
      'user:text',
      'tool:tool',
      'tool:tool',
      'assistant:text',
      'system:turn_end',
    ]);
    const tool = history[1]?.content;
    expect(tool?.kind === 'tool' && tool.result?.output).toContain('README.md');
    expect(history.at(-1)?.content).toEqual({
      kind: 'turn_end',
      status: 'completed',
      durationMs: 8481,
      numTurns: 3,
      costUsd: 0.0425503,
    });
    expect(new Set(history.map((m) => m.turnId)).size).toBe(1);
    expect(sessions.get(id)).toMatchObject({
      status: 'idle',
      claudeSessionId: '6361a41b-5d19-4228-baeb-7c99e68eb18a',
    });
  });

  it('records denials and a broken sandbox as notices', async () => {
    const { id } = sessions.create('p1');
    await sessions.send(id, 'replay:git-push-denied.jsonl').done;
    expect(kinds(sessions.messages(id))).toContain('system:notice:permission_denied');

    const other = sessions.create('p1');
    const outcome = await sessions.send(other.id, 'replay:explain-sandbox-unavailable.jsonl').done;
    expect(outcome.status).toBe('sandbox_unavailable');
    expect(kinds(sessions.messages(other.id))).toContain('system:notice:sandbox_unavailable');
    expect(sessions.get(other.id)?.status).toBe('error');
  });

  it('an expired OAuth token ends the turn with a renewal notice (real CLI capture)', async () => {
    const { id } = sessions.create('p1');
    const outcome = await sessions.send(id, 'replay:auth-failed.jsonl exit:1').done;
    expect(outcome.status).toBe('failed');
    const notices = sessions
      .messages(id)
      .flatMap((m) => (m.content.kind === 'notice' ? [m.content] : []));
    const auth = notices.find((n) => n.code === 'auth_failed');
    expect(auth?.message).toContain('claude setup-token');
    expect(auth?.level).toBe('error');
    expect(notices.map((n) => n.code)).not.toContain('turn_failed');
  });

  it('an ordinary failure gets no auth notice', async () => {
    const { id } = sessions.create('p1');
    await sessions.send(id, 'crash').done;
    expect(kinds(sessions.messages(id))).not.toContain('system:notice:auth_failed');
  });

  it('stop() ends the running turn as stopped', async () => {
    const { id } = sessions.create('p1');
    expect(sessions.stop(id)).toBe(false);
    const sent = sessions.send(id, 'hang');
    const unsubscribe = sessions.subscribe(id, (event) => {
      if (event.type === 'stream' && event.event.type === 'session_init') sessions.stop(id);
    });
    const outcome = await sent.done;
    unsubscribe();
    expect(outcome.status).toBe('stopped');
    expect(sessions.messages(id).at(-1)?.content).toMatchObject({
      kind: 'turn_end',
      status: 'stopped',
    });
    expect(sessions.get(id)?.status).toBe('idle');
  });

  it('notifies subscribers in order', async () => {
    const { id } = sessions.create('p1');
    const seen: SessionEvent['type'][] = [];
    sessions.subscribe(id, (event) => {
      if (seen.at(-1) !== event.type) seen.push(event.type);
    });
    await sessions.send(id, 'memo:hola').done;
    // user message, queued, started, streamed events, then the stored assistant text and
    // turn_end (consecutive duplicates collapsed), finished.
    expect(seen).toEqual([
      'message',
      'turn_queued',
      'turn_started',
      'stream',
      'message',
      'turn_finished',
    ]);
  });

  it('after each turn, runs afterTurn in the queue slot and broadcasts to the project', async () => {
    addProject('p2', 'beta');
    const order: string[] = [];
    const queue = new TurnQueue();
    const service = createSessionService({
      db,
      paths: createProjectPaths(root),
      runner: createRunner({
        command: [process.execPath, FAKE],
        env: { PATH: process.env['PATH'] },
      }),
      queue,
      afterTurn: async (projectId) => {
        order.push(`after:${projectId}:busy=${queue.isBusy(projectId)}`);
        service.broadcast(projectId, {
          type: 'diff_updated',
          diff: { base: 'b'.repeat(40), version: 'v', files: [], additions: 0, deletions: 0 },
        });
      },
    });
    const a = service.create('p1');
    const b = service.create('p1');
    const other = service.create('p2');
    const seen: string[] = [];
    service.subscribe(b.id, (e) => seen.push(`b:${e.type}`));
    service.subscribe(other.id, (e) => seen.push(`other:${e.type}`));
    await service.send(a.id, 'hola').done;
    expect(order).toEqual(['after:p1:busy=true']);
    expect(seen).toEqual(['b:diff_updated']);
  });

  it('before each turn, prepares the project inside the queue slot (F39)', async () => {
    const order: string[] = [];
    const queue = new TurnQueue();
    const service = createSessionService({
      db,
      paths: createProjectPaths(root),
      runner: createRunner({
        command: [process.execPath, FAKE],
        env: { PATH: process.env['PATH'] },
      }),
      queue,
      prepareProject: async (projectId) => {
        order.push(`prepare:${projectId}:busy=${queue.isBusy(projectId)}`);
      },
    });
    const { id } = service.create('p1');
    expect((await service.send(id, 'uno').done).status).toBe('completed');
    expect((await service.send(id, 'dos').done).status).toBe('completed');
    // Once per message, inside the project's slot.
    expect(order).toEqual(['prepare:p1:busy=true', 'prepare:p1:busy=true']);
  });

  it('a failing afterTurn does not fail the turn', async () => {
    const errors: string[] = [];
    const service = createSessionService({
      db,
      paths: createProjectPaths(root),
      runner: createRunner({
        command: [process.execPath, FAKE],
        env: { PATH: process.env['PATH'] },
      }),
      queue: new TurnQueue(),
      afterTurn: () => Promise.reject(new Error('git roto')),
      onError: (error, context) => errors.push(`${context}:${(error as Error).message}`),
    });
    const { id } = service.create('p1');
    expect((await service.send(id, 'hola').done).status).toBe('completed');
    expect(errors).toEqual(['afterTurn:git roto']);
  });

  it('per-turn hooks run in the slot around the CLI; a failing beforeTurn skips the CLI', async () => {
    const order: string[] = [];
    const { id } = sessions.create('p1');
    const ok = await sessions.send(id, 'hola', {
      beforeTurn: async () => {
        order.push('before');
      },
      afterTurn: async (outcome) => {
        order.push(`after:${outcome.status}`);
      },
    }).done;
    expect(ok.status).toBe('completed');
    expect(order).toEqual(['before', 'after:completed']);

    rmSync(join(root, 'alpha', '.fake-claude.json'), { force: true });
    const failed = await sessions.send(id, 'otra', {
      beforeTurn: () => Promise.reject(new Error('no se pudo instalar Spec Kit')),
      afterTurn: async (outcome) => {
        order.push(`after:${outcome.status}`);
      },
    }).done;
    expect(failed).toMatchObject({ status: 'failed', error: 'no se pudo instalar Spec Kit' });
    // The CLI never ran.
    expect(existsSync(join(root, 'alpha', '.fake-claude.json'))).toBe(false);
    expect(order.at(-1)).toBe('after:failed');
    const last = sessions.messages(id).slice(-2);
    expect(kinds(last)).toEqual(['system:notice:turn_failed', 'system:turn_end']);
    expect(sessions.get(id)?.status).toBe('error');
  });

  it('tells onTurnFinished how every turn ended', async () => {
    const finished: string[] = [];
    const service = createSessionService({
      db,
      paths: createProjectPaths(root),
      runner: createRunner({
        command: [process.execPath, FAKE],
        env: { PATH: process.env['PATH'] },
      }),
      queue: new TurnQueue(),
      onTurnFinished: (projectId, sessionId, outcome) =>
        finished.push(`${projectId}:${sessionId === id ? 's' : '?'}:${outcome.status}`),
    });
    const { id } = service.create('p1');
    await service.send(id, 'hola').done;
    await service.send(id, 'otra', { beforeTurn: () => Promise.reject(new Error('x')) }).done;
    expect(finished).toEqual(['p1:s:completed', 'p1:s:failed']);
  });

  it('refuses messages while the project is not ready', () => {
    const { id } = sessions.create('p1');
    db.prepare("UPDATE projects SET status = 'error' WHERE id = 'p1'").run();
    expect(() => sessions.send(id, 'hola')).toThrow(
      expect.objectContaining({ code: 'project_not_ready' }),
    );
    expect(sessions.messages(id)).toEqual([]);
  });

  it('after a restart, closes the turn that was running', async () => {
    const { id } = sessions.create('p1');
    await sessions.send(id, 'replay:explain-repo.jsonl').done;
    // Simulate a crash mid-turn: running session, a tool card without result.
    db.prepare("UPDATE sessions SET status = 'running' WHERE id = ?").run(id);
    db.prepare(
      `INSERT INTO messages (session_id, turn_id, role, content) VALUES (?, 't', 'tool', ?)`,
    ).run(
      id,
      JSON.stringify({
        kind: 'tool',
        toolUseId: 'x',
        name: 'Bash',
        summary: 'ls',
        input: {},
        result: null,
      }),
    );
    const restarted = createSessionService({
      db,
      paths: createProjectPaths(root),
      runner: createRunner({
        command: [process.execPath, FAKE],
        env: { PATH: process.env['PATH'] },
      }),
      queue: new TurnQueue(),
    });
    expect(restarted.get(id)?.status).toBe('error');
    const messages = restarted.messages(id);
    expect(kinds(messages).at(-1)).toBe('system:notice:server_restarted');
    const tool = messages.at(-2)?.content;
    expect(tool?.kind === 'tool' && tool.result?.isError).toBe(true);
    // A healthy session is left alone, and recovery runs once.
    const again = createSessionService({
      db,
      paths: createProjectPaths(root),
      runner: createRunner(),
      queue: new TurnQueue(),
    });
    expect(again.messages(id)).toHaveLength(messages.length);
  });

  it('rejects empty messages and unknown sessions', () => {
    const { id } = sessions.create('p1');
    expect(() => sessions.send(id, '   ')).toThrow(/empty/);
    expect(() => sessions.send('nope', 'x')).toThrow(/session not found/);
  });
});

describe('session routes', () => {
  const projects: ProjectService = {
    list: () => [],
    get: () => undefined,
    create: () => Promise.reject(new Error('x')),
    removeFailed: () => Promise.reject(new Error('x')),
    purge: () => Promise.reject(new Error('not used')),
    remove: () => Promise.reject(new Error('x')),
    update: () => Promise.reject(new Error('not used')),
    archive: () => {
      throw new Error('x');
    },
  };
  const app = () => buildApp({ auth: openAccess, projects, sessions });

  it('POST /api/projects/:id/sessions', async () => {
    const res = await app().inject({
      method: 'POST',
      url: '/api/projects/p1/sessions',
      payload: { title: 'Chat' },
    });
    expect(res.statusCode).toBe(201);
    expect(sessionDtoSchema.parse(res.json())).toMatchObject({ title: 'Chat' });
    expect(
      (await app().inject({ method: 'POST', url: '/api/projects/nope/sessions' })).statusCode,
    ).toBe(404);
    addProject('p3', 'gamma', 'error');
    const notReady = await app().inject({ method: 'POST', url: '/api/projects/p3/sessions' });
    expect(notReady.statusCode).toBe(409);
    expect(notReady.json()).toMatchObject({ error: 'project_not_ready' });
  });

  it('a browser screenshot is stored with the session and served by GET /api/tool-images/:id', async () => {
    const { id } = sessions.create('p1');
    const frames: string[] = [];
    const off = sessions.subscribe(id, (event) => frames.push(JSON.stringify(event)));
    await sessions.send(id, 'replay:browser-screenshot.jsonl').done;
    off();
    const tool = sessions.messages(id).find((m) => m.content.kind === 'tool');
    expect(tool?.content.kind).toBe('tool');
    if (tool?.content.kind !== 'tool') return;
    const images = tool.content.result?.images ?? [];
    expect(images).toHaveLength(1);
    expect(images[0]?.mediaType).toBe('image/png');
    // The bytes are in their table, never in the message nor in the WebSocket frames.
    expect(JSON.stringify(tool)).not.toContain('iVBOR');
    expect(frames.join('\n')).not.toContain('iVBOR');
    expect(frames.some((f) => f.includes(images[0]?.id ?? '-'))).toBe(true);

    const res = await app().inject({ method: 'GET', url: `/api/tool-images/${images[0]?.id}` });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.rawPayload.subarray(1, 4).toString('latin1')).toBe('PNG');
    for (const bad of ['nope', '00000000-0000-4000-8000-000000000000']) {
      expect(
        (await app().inject({ method: 'GET', url: `/api/tool-images/${bad}` })).statusCode,
      ).toBe(404);
    }
  });

  it('GET /api/sessions/:id/messages and POST /api/sessions/:id/stop', async () => {
    const { id } = sessions.create('p1');
    await sessions.send(id, 'memo:hola').done;
    const res = await app().inject({ method: 'GET', url: `/api/sessions/${id}/messages` });
    expect(res.statusCode).toBe(200);
    expect((res.json() as unknown[]).map((m) => messageDtoSchema.parse(m).role)).toEqual([
      'user',
      'assistant',
      'system',
    ]);
    expect(
      (await app().inject({ method: 'GET', url: '/api/sessions/nope/messages' })).statusCode,
    ).toBe(404);
    const stop = await app().inject({ method: 'POST', url: `/api/sessions/${id}/stop` });
    expect(stop.json()).toEqual({ stopped: false });
    expect(
      (await app().inject({ method: 'POST', url: '/api/sessions/nope/stop' })).statusCode,
    ).toBe(404);
  });

  it('PATCH and DELETE /api/sessions/:id: rename, refuse while busy, then delete', async () => {
    const { id } = sessions.create('p1');
    const renamed = await app().inject({
      method: 'PATCH',
      url: `/api/sessions/${id}`,
      payload: { title: '  Login con Google  ' },
    });
    expect(renamed.statusCode).toBe(200);
    expect(sessionDtoSchema.parse(renamed.json()).title).toBe('Login con Google');
    const blank = await app().inject({
      method: 'PATCH',
      url: `/api/sessions/${id}`,
      payload: { title: ' ' },
    });
    expect(blank.statusCode).toBe(400);
    expect(blank.json()).toMatchObject({ error: 'invalid_input', field: 'title' });

    // A turn running and one queued behind it: the conversation cannot go.
    const first = sessions.send(id, 'memo:uno:200');
    const second = sessions.send(id, 'memo:dos');
    const busy = await app().inject({ method: 'DELETE', url: `/api/sessions/${id}` });
    expect(busy.statusCode).toBe(409);
    expect(busy.json()).toMatchObject({ error: 'session_busy' });
    await first.done;
    expect((await app().inject({ method: 'DELETE', url: `/api/sessions/${id}` })).statusCode).toBe(
      409,
    );
    await second.done;

    const events: string[] = [];
    sessions.subscribe(id, (event) => events.push(event.type));
    const deleted = await app().inject({ method: 'DELETE', url: `/api/sessions/${id}` });
    expect(deleted.statusCode).toBe(204);
    expect(events).toEqual(['session_deleted']);
    expect(sessions.get(id)).toBeUndefined();
    expect(db.prepare('SELECT COUNT(*) AS n FROM messages WHERE session_id = ?').get(id)).toEqual({
      n: 0,
    });
    expect((await app().inject({ method: 'DELETE', url: `/api/sessions/${id}` })).statusCode).toBe(
      404,
    );
    expect(
      (await app().inject({ method: 'PATCH', url: '/api/sessions/nope', payload: { title: 'x' } }))
        .statusCode,
    ).toBe(404);
  });
});

describe('several conversations per project', () => {
  it('names a conversation after its first message and lists by latest activity', async () => {
    const older = sessions.create('p1');
    const newer = sessions.create('p1');
    const named = sessions.create('p1', 'Spec: health');
    await sessions.send(
      older.id,
      `memo:${'agrega un endpoint /health que '.repeat(4)}\nsegunda línea`,
    ).done;
    await sessions.send(named.id, 'memo:hola').done;
    const list = sessions.listForProject('p1');
    // Activity first: the last one used, then the other used one, then the unused one.
    expect(list.map((s) => s.id)).toEqual([named.id, older.id, newer.id]);
    expect(list[0]?.title).toBe('Spec: health');
    expect(list[1]?.title).toMatch(/^memo:agrega un endpoint \/health .*…$/);
    expect(list[1]?.title?.length).toBeLessThanOrEqual(60);
    expect(list[2]?.title).toBeNull();
  });

  it('conversations from before titles take their first message as the title', async () => {
    const { id } = sessions.create('p1');
    await sessions.send(id, 'memo:revisa el login').done;
    db.prepare('UPDATE sessions SET title = NULL WHERE id = ?').run(id);
    expect(sessions.listForProject('p1')[0]?.title).toBe('memo:revisa el login');
  });

  it('turns of different conversations of a project wait for each other', async () => {
    const a = sessions.create('p1');
    const b = sessions.create('p1');
    const first = sessions.send(a.id, 'memo:uno:200');
    const second = sessions.send(b.id, 'memo:dos');
    expect(second.position).toBe(1);
    await Promise.all([first.done, second.done]);
  });
});
