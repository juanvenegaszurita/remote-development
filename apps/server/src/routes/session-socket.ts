import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import {
  clientMessageSchema,
  MAX_USER_MESSAGE_LENGTH,
  SOCKET_CLOSE_GONE,
  SOCKET_CLOSE_SESSION_GONE,
  SOCKET_CLOSE_UNAUTHORIZED,
  type ServerMessage,
  type TurnSummary,
  type CurrentUser,
} from '@devpod/shared';
import {
  SessionError,
  type SessionErrorCode,
  type SessionEvent,
  type SessionService,
} from '../agent/sessions.js';
import type { TurnOutcome } from '../agent/runner.js';
import { CF_ACCESS_HEADER } from '../auth/cloudflare.js';
import { sameOrigin, type Auth } from '../auth/index.js';

export interface SessionSocketOptions {
  /** Ping interval; a client that misses one pong is dropped. */
  heartbeatMs?: number;
  /** Close a client that falls this far behind (bytes queued in its socket). */
  maxBufferedBytes?: number;
  /** Whether a person may open a chat (F11-02); checked on connect and on every re-check. */
  canOpen?: (user: CurrentUser, sessionId: string) => boolean;
}

export { SOCKET_CLOSE_UNAUTHORIZED as CLOSE_UNAUTHORIZED };

const SOCKET_PATH = /^\/api\/sessions\/([^/]+)\/ws$/;

/** Errors sending a message can give (session_busy is only for deleting, provider_unavailable only for creating). */
type SendErrorCode = Exclude<SessionErrorCode, 'session_busy' | 'provider_unavailable'>;

const errorMessages: Record<SendErrorCode, string> = {
  project_not_found: 'No existe ese proyecto.',
  project_not_ready: 'El proyecto todavía no está listo (se está clonando o falló al crearse).',
  session_not_found: 'No existe esa sesión.',
  empty_message: 'El mensaje está vacío.',
};

export const toTurnSummary = (outcome: TurnOutcome): TurnSummary => ({
  status: outcome.status,
  exitCode: outcome.exitCode,
  claudeSessionId: outcome.claudeSessionId,
  ...(outcome.error === undefined ? {} : { error: outcome.error }),
});

/** Maps a service event to its wire form; stderr and parser warnings stay on the server. */
export const toServerMessage = (
  event: Exclude<SessionEvent, { type: 'project_archived' | 'session_deleted' }>,
): ServerMessage =>
  event.type === 'turn_finished'
    ? { type: 'turn_finished', turnId: event.turnId, outcome: toTurnSummary(event.outcome) }
    : event;

function reject(socket: Duplex, status: 401 | 403 | 404, reason: string): void {
  socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

/**
 * One WebSocket per open chat: GET /api/sessions/:id/ws.
 * The first frame is a snapshot; then every event of the session, live.
 */
export function registerSessionSocket(
  app: FastifyInstance,
  sessions: SessionService,
  auth: Auth,
  options: SessionSocketOptions = {},
): void {
  const heartbeatMs = options.heartbeatMs ?? 30_000;
  const maxBufferedBytes = options.maxBufferedBytes ?? 4 * 1024 * 1024;
  // A frame holds one user message (plus JSON escaping), nothing larger.
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_USER_MESSAGE_LENGTH * 6 + 1024,
  });
  const alive = new WeakMap<WebSocket, boolean>();
  /** The headers each socket was opened with: its access is re-checked with them. */
  const credentials = new WeakMap<WebSocket, IncomingHttpHeaders>();
  const chatOf = new WeakMap<WebSocket, string>();
  const canOpen = options.canOpen ?? (() => true);

  async function recheck(ws: WebSocket): Promise<void> {
    const headers = credentials.get(ws);
    const sessionId = chatOf.get(ws);
    const user = headers === undefined ? null : await auth.authenticate(headers).catch(() => null);
    if (ws.readyState !== WebSocket.OPEN) return;
    if (user === null) {
      ws.close(SOCKET_CLOSE_UNAUTHORIZED, 'unauthorized');
    } else if (sessionId === undefined || !canOpen(user, sessionId)) {
      // Still logged in, but the project is no longer shared with them: like an archived one.
      ws.close(SOCKET_CLOSE_GONE, 'project gone');
    }
  }
  const recheckAll = () => {
    for (const ws of wss.clients) void recheck(ws);
  };
  const stopRevokeListener = auth.onRevoke(recheckAll);

  app.server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    void upgrade(request, socket, head).catch((error: unknown) => {
      app.log.error({ err: error }, 'websocket upgrade failed');
      socket.destroy();
    });
  });

  async function upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    // Access first: nothing about sessions is revealed to a stranger.
    if (!sameOrigin(request.headers)) return reject(socket, 403, 'Forbidden');
    const user = await auth.authenticate(request.headers);
    if (!user) return reject(socket, 401, 'Unauthorized');
    const pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
    const match = SOCKET_PATH.exec(pathname);
    const sessionId = match?.[1] === undefined ? undefined : decodeURIComponent(match[1]);
    if (sessionId === undefined) return reject(socket, 404, 'Not Found');
    if (!sessions.get(sessionId) || !canOpen(user, sessionId)) {
      return reject(socket, 404, 'Not Found');
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      chatOf.set(ws, sessionId);
      credentials.set(ws, {
        cookie: request.headers.cookie,
        [CF_ACCESS_HEADER]: request.headers[CF_ACCESS_HEADER],
      });
      connect(ws, sessionId, user.id);
    });
  }

  function connect(ws: WebSocket, sessionId: string, userId: string): void {
    alive.set(ws, true);
    ws.on('pong', () => alive.set(ws, true));

    const send = (message: ServerMessage): void => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (ws.bufferedAmount > maxBufferedBytes) {
        // Too slow: it reconnects and gets a fresh snapshot.
        ws.close(1013, 'too slow');
        return;
      }
      ws.send(JSON.stringify(message));
    };
    const sendError = (code: Extract<ServerMessage, { type: 'error' }>['code'], message: string) =>
      send({ type: 'error', code, message });

    // Subscribe and snapshot in the same tick: no event can fall between them.
    const unsubscribe = sessions.subscribe(sessionId, (event) => {
      if (event.type === 'project_archived') ws.close(SOCKET_CLOSE_GONE, 'project archived');
      else if (event.type === 'session_deleted') {
        ws.close(SOCKET_CLOSE_SESSION_GONE, 'session deleted');
      } else send(toServerMessage(event));
    });
    const session = sessions.get(sessionId);
    if (!session) {
      unsubscribe();
      ws.close(1008, 'session not found');
      return;
    }
    send({
      type: 'snapshot',
      session,
      messages: sessions.messages(sessionId),
      runningTurnId: sessions.runningTurn(sessionId),
    });

    ws.on('message', (data: RawData, isBinary: boolean) => {
      let parsed: unknown;
      try {
        parsed = isBinary ? undefined : JSON.parse(rawToString(data));
      } catch {
        parsed = undefined;
      }
      const input = clientMessageSchema.safeParse(parsed);
      if (!input.success) {
        sendError('invalid_message', 'Mensaje inválido.');
        return;
      }
      if (input.data.type === 'stop') {
        sessions.stop(sessionId);
        return;
      }
      try {
        const { turnId, done } = sessions.send(sessionId, input.data.text, { userId });
        done.catch((error: unknown) => {
          app.log.error({ sessionId, turnId, err: error }, 'turn crashed');
          sendError('turn_crashed', 'El turno terminó con un error interno del servidor.');
        });
      } catch (error) {
        if (
          !(error instanceof SessionError) ||
          error.code === 'session_busy' ||
          error.code === 'provider_unavailable'
        ) {
          throw error;
        }
        sendError(error.code, errorMessages[error.code]);
      }
    });

    ws.on('close', unsubscribe);
    ws.on('error', (error) => app.log.warn({ sessionId, err: error }, 'session socket error'));
  }

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (alive.get(ws) === false) {
        ws.terminate();
        continue;
      }
      alive.set(ws, false);
      ws.ping();
    }
    // A cookie or Access token that expired while the socket was open ends it.
    recheckAll();
  }, heartbeatMs);
  heartbeat.unref();

  // preClose: Fastify waits for open connections before onClose runs.
  app.addHook('preClose', (done) => {
    clearInterval(heartbeat);
    stopRevokeListener();
    for (const ws of wss.clients) ws.close(1001, 'server shutting down');
    wss.close(() => done());
  });
}

function rawToString(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return data.toString('utf8');
}
