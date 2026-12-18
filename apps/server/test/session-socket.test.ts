import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import {
  serverMessageSchema,
  SOCKET_CLOSE_GONE,
  SOCKET_CLOSE_SESSION_GONE,
  type ServerMessage,
} from '@devpod/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { TurnQueue } from '../src/agent/queue.js';
import { createRunner } from '../src/agent/runner.js';
import { createSessionService, type SessionService } from '../src/agent/sessions.js';
import { buildApp } from '../src/app.js';
import { openAccess, testAdmin } from './helpers/auth.js';
import type { Database } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import { createProjectPaths } from '../src/projects/paths.js';
import type { ProjectService } from '../src/projects/service.js';

const FAKE = join(import.meta.dirname, 'helpers', 'fake-claude.mjs');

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

let root: string;
let db: Database;
let sessions: SessionService;
let app: FastifyInstance;
let base: string;
const clients: WebSocket[] = [];
/** Whose connectors each turn asked for (F12). */
let connectorsAskedFor: string[];

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'devpod-socket-'));
  db = new BetterSqlite3(':memory:');
  db.pragma('foreign_keys = ON');
  migrate(db);
  db.prepare(
    "INSERT INTO projects (id, slug, name, repo_url, status) VALUES ('p1', 'alpha', 'alpha', 'u', 'ready')",
  ).run();
  mkdirSync(join(root, 'alpha'));
  connectorsAskedFor = [];
  sessions = createSessionService({
    connectors: (userId) => {
      connectorsAskedFor.push(userId);
      return { servers: {}, secrets: [], deny: [] };
    },
    db,
    paths: createProjectPaths(root),
    runner: createRunner({ command: [process.execPath, FAKE], env: { PATH: process.env['PATH'] } }),
    queue: new TurnQueue(),
  });
  app = buildApp({ auth: openAccess, projects, sessions, socket: { heartbeatMs: 100 } });
  await app.listen({ port: 0, host: '127.0.0.1' });
  base = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  for (const ws of clients.splice(0)) ws.terminate();
  await app.close();
  db.close();
  rmSync(root, { recursive: true, force: true });
});

/** A client that validates every frame, as the PWA will. */
class Client {
  readonly frames: ServerMessage[] = [];
  readonly ws: WebSocket;
  #waiters: (() => void)[] = [];

  constructor(sessionId: string, options: { autoPong?: boolean } = {}) {
    this.ws = new WebSocket(`${base}/api/sessions/${sessionId}/ws`, options);
    clients.push(this.ws);
    this.ws.on('message', (data: Buffer) => {
      this.frames.push(serverMessageSchema.parse(JSON.parse(data.toString('utf8'))));
      for (const wake of this.#waiters.splice(0)) wake();
    });
  }

  send(message: unknown): void {
    this.ws.send(typeof message === 'string' ? message : JSON.stringify(message));
  }

  async waitFor<T extends ServerMessage['type']>(
    type: T,
    where: (frame: Extract<ServerMessage, { type: T }>) => boolean = () => true,
  ): Promise<Extract<ServerMessage, { type: T }>> {
    const deadline = Date.now() + 5000;
    for (;;) {
      const found = this.frames.find(
        (f): f is Extract<ServerMessage, { type: T }> =>
          f.type === type && where(f as Extract<ServerMessage, { type: T }>),
      );
      if (found) return found;
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${type}`);
      await new Promise<void>((resolve) => {
        this.#waiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
  }
}

const closed = (ws: WebSocket) =>
  new Promise<number>((resolve) => ws.on('close', (code: number) => resolve(code)));

const upgradeStatus = (path: string) =>
  new Promise<number>((resolve, reject) => {
    const ws = new WebSocket(`${base}${path}`);
    ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
    ws.on('open', () => reject(new Error('should not open')));
    ws.on('error', () => undefined);
  });

describe('session WebSocket', () => {
  it('forwards project events (diff_updated) to every chat of the project', async () => {
    const a = new Client(sessions.create('p1').id);
    const b = new Client(sessions.create('p1').id);
    await a.waitFor('snapshot');
    await b.waitFor('snapshot');
    const diff = { base: 'c'.repeat(40), version: 'v', files: [], additions: 0, deletions: 0 };
    sessions.broadcast('p1', { type: 'diff_updated', diff });
    expect((await a.waitFor('diff_updated')).diff).toEqual(diff);
    expect((await b.waitFor('diff_updated')).diff).toEqual(diff);
  });

  it('closes every chat of an archived project for good', async () => {
    const id = sessions.create('p1').id;
    const a = new Client(id);
    await a.waitFor('snapshot');
    const code = closed(a.ws);
    db.prepare("UPDATE projects SET status = 'archived' WHERE id = 'p1'").run();
    sessions.broadcast('p1', { type: 'project_archived' });
    expect(await code).toBe(SOCKET_CLOSE_GONE);
    expect(await upgradeStatus(`/api/sessions/${id}/ws`)).toBe(404);
    expect(sessions.get(id)).toBeUndefined();
    expect(() => sessions.send(id, 'hola')).toThrow(/session/);
  });

  it('closes the chats of a deleted conversation, and only those', async () => {
    const gone = sessions.create('p1').id;
    const kept = sessions.create('p1').id;
    const a = new Client(gone);
    const b = new Client(kept);
    await Promise.all([a.waitFor('snapshot'), b.waitFor('snapshot')]);
    const code = closed(a.ws);
    sessions.remove(gone);
    expect(await code).toBe(SOCKET_CLOSE_SESSION_GONE);
    expect(b.ws.readyState).toBe(WebSocket.OPEN);
    expect(await upgradeStatus(`/api/sessions/${gone}/ws`)).toBe(404);
  });

  it('sends a snapshot first, with the stored history', async () => {
    const { id } = sessions.create('p1', 'Chat');
    await sessions.send(id, 'memo:kiwi').done;
    const client = new Client(id);
    const snapshot = await client.waitFor('snapshot');
    expect(client.frames[0]?.type).toBe('snapshot');
    expect(snapshot.session).toMatchObject({ id, title: 'Chat', status: 'idle' });
    expect(snapshot.messages.map((m) => m.content.kind)).toEqual(['text', 'text', 'turn_end']);
    expect(snapshot.runningTurnId).toBeNull();
  });

  it('streams the text while the CLI is still running, then stops on request', async () => {
    const { id } = sessions.create('p1');
    const client = new Client(id);
    await client.waitFor('snapshot');
    client.send({ type: 'user_message', text: 'talk:hola desde el pod' });

    const queued = await client.waitFor('turn_queued');
    expect(queued.position).toBe(0);
    const delta = await client.waitFor(
      'stream',
      (f) => f.event.type === 'text_delta' && f.turnId === queued.turnId,
    );
    expect(delta.event).toMatchObject({ type: 'text_delta', text: 'hola desde el pod' });
    // The process has not exited: the text arrived live, not at the end.
    expect(sessions.runningTurn(id)).toBe(queued.turnId);
    expect(client.frames.some((f) => f.type === 'turn_finished')).toBe(false);

    client.send({ type: 'stop' });
    const finished = await client.waitFor('turn_finished');
    expect(finished.outcome.status).toBe('stopped');
    expect(finished.outcome).not.toHaveProperty('stderr');
    // The streamed text was also stored.
    const stored = await client.waitFor(
      'message',
      (f) => f.message.role === 'assistant' && f.message.content.kind === 'text',
    );
    expect(stored.message.content).toEqual({ kind: 'text', text: 'hola desde el pod' });
  });

  it('replays a real CLI turn in order and every frame validates', async () => {
    const { id } = sessions.create('p1');
    const client = new Client(id);
    await client.waitFor('snapshot');
    client.send({ type: 'user_message', text: 'replay:explain-repo.jsonl' });
    const finished = await client.waitFor('turn_finished');
    expect(finished.outcome.status).toBe('completed');
    // The turn gets the connectors of whoever opened the socket.
    expect(connectorsAskedFor).toEqual([testAdmin.id]);

    const types = client.frames.map((f) =>
      f.type === 'stream' ? `stream:${f.event.type}` : f.type,
    );
    expect(types.indexOf('turn_queued')).toBeLessThan(types.indexOf('turn_started'));
    expect(types.indexOf('stream:session_init')).toBeGreaterThan(types.indexOf('turn_started'));
    expect(types.indexOf('stream:text_delta')).toBeGreaterThan(
      types.indexOf('stream:session_init'),
    );
    expect(types.at(-1)).toBe('turn_finished');

    const streamed = client.frames
      .flatMap((f) => (f.type === 'stream' && f.event.type === 'text_delta' ? [f.event.text] : []))
      .join('');
    const stored = sessions
      .messages(id)
      .flatMap((m) => (m.role === 'assistant' && m.content.kind === 'text' ? [m.content.text] : []))
      .join('');
    expect(streamed).toBe(stored);
    expect(streamed.length).toBeGreaterThan(0);
  });

  it('gives a reconnecting client the running turn, and all clients the same events', async () => {
    const { id } = sessions.create('p1');
    const first = new Client(id);
    await first.waitFor('snapshot');
    first.send({ type: 'user_message', text: 'hang' });
    const started = await first.waitFor('turn_started');

    const second = new Client(id);
    const snapshot = await second.waitFor('snapshot');
    expect(snapshot.runningTurnId).toBe(started.turnId);
    expect(snapshot.session.status).toBe('running');

    second.send({ type: 'stop' });
    await Promise.all([first.waitFor('turn_finished'), second.waitFor('turn_finished')]);
  });

  it('answers bad frames with an error and keeps the connection', async () => {
    const { id } = sessions.create('p1');
    const client = new Client(id);
    await client.waitFor('snapshot');
    for (const bad of [
      'no es json',
      { type: 'user_message', text: '   ' },
      { type: 'user_message' },
      { type: 'borrar_todo' },
    ]) {
      client.send(bad);
    }
    client.ws.send(Buffer.from([1, 2, 3]), { binary: true });
    await expect
      .poll(() => client.frames.filter((f) => f.type === 'error').length, { timeout: 5000 })
      .toBe(5);
    for (const frame of client.frames.filter((f) => f.type === 'error')) {
      expect(frame).toEqual({
        type: 'error',
        code: 'invalid_message',
        message: 'Mensaje inválido.',
      });
    }
    expect(client.ws.readyState).toBe(WebSocket.OPEN);
    expect(sessions.messages(id)).toEqual([]);
  });

  it('closes a frame larger than any allowed message', async () => {
    const { id } = sessions.create('p1');
    const client = new Client(id);
    await client.waitFor('snapshot');
    const code = closed(client.ws);
    client.send({ type: 'user_message', text: 'x'.repeat(1_000_000) });
    expect(await code).toBe(1009);
  });

  it('rejects the upgrade for unknown sessions and paths', async () => {
    expect(await upgradeStatus('/api/sessions/nope/ws')).toBe(404);
    expect(await upgradeStatus('/api/projects/p1/ws')).toBe(404);
    expect(await upgradeStatus('/otra/cosa')).toBe(404);
  });

  it('drops a client that stops answering pings', async () => {
    const { id } = sessions.create('p1');
    const client = new Client(id, { autoPong: false });
    await client.waitFor('snapshot');
    expect(await closed(client.ws)).toBe(1006);
  });

  it('closes clients when the server shuts down', async () => {
    const { id } = sessions.create('p1');
    const client = new Client(id);
    await client.waitFor('snapshot');
    const code = closed(client.ws);
    await app.close();
    expect(await code).toBe(1001);
  });
});
