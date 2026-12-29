import { randomUUID } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import {
  DEFAULT_PROVIDER,
  RESERVED_CONNECTOR_NAMES,
  type DeployStatus,
  type DiffSummary,
  messageContentSchema,
  type MessageContent,
  type MessageDto,
  type Provider,
  type SessionDto,
  type StreamEvent,
  type WorkflowRunDto,
} from '@devpod/shared';
import type { CliAgents } from '../agents/store.js';
import type { TurnConnectors } from '../connectors/store.js';
import type { ProjectPaths } from '../projects/paths.js';
import { clipToolInput, toolImagesOf } from './parser.js';
import type { TurnQueue } from './queue.js';
import { isClaudeSessionId, type Runner, type TurnHandle, type TurnOutcome } from './runner.js';

export type SessionErrorCode =
  | 'project_not_found'
  | 'project_not_ready'
  | 'session_not_found'
  | 'empty_message'
  | 'session_busy'
  /** The provider asked for is not set up in this pod (F22). */
  | 'provider_unavailable';

export class SessionError extends Error {
  override name = 'SessionError';
  constructor(
    readonly code: SessionErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** Everything a subscriber (the session WebSocket) receives for a session. */
export type SessionEvent =
  | { type: 'turn_queued'; turnId: string; position: number }
  | { type: 'turn_started'; turnId: string }
  | { type: 'stream'; turnId: string; event: StreamEvent }
  | { type: 'message'; message: MessageDto }
  | { type: 'turn_finished'; turnId: string; outcome: TurnOutcome }
  | { type: 'diff_updated'; diff: DiffSummary }
  | { type: 'deploy_status'; deploy: DeployStatus }
  | { type: 'workflow_updated'; workflow: WorkflowRunDto }
  /** The project was archived: the socket closes (it is not a wire frame). */
  | { type: 'project_archived' }
  /** This conversation was deleted: its sockets close (it is not a wire frame). */
  | { type: 'session_deleted' };

/** Events of a whole project, sent to every session of it. */
export type ProjectEvent = Extract<
  SessionEvent,
  { type: 'diff_updated' | 'deploy_status' | 'workflow_updated' | 'project_archived' }
>;

export interface SendResult {
  turnId: string;
  /** 0 = runs now; n = n turns of this project ahead of it. */
  position: number;
  done: Promise<TurnOutcome>;
}

/** Work of one turn that must run in the project's queue slot, around the CLI. */
export interface TurnHooks {
  /**
   * Before the CLI starts. If it throws, the CLI does not run and the turn fails with its
   * message (it should be in Spanish).
   */
  beforeTurn?: () => Promise<void>;
  /** After the CLI (and before the project's afterTurn). Errors go to onError. */
  afterTurn?: (outcome: TurnOutcome) => Promise<void>;
  /**
   * Runs the turn as this global agent (--agent), in a new Claude session: the CLI keeps
   * a resumed session's agent, so the step never resumes the conversation's one.
   */
  agent?: string;
  /** Who sent the message: the turn gets their enabled connectors (F12). */
  userId?: string;
}

export interface SessionService {
  create(projectId: string, title?: string, provider?: Provider): SessionDto;
  get(sessionId: string): SessionDto | undefined;
  /** The project's conversations, the one with the latest activity first. */
  listForProject(projectId: string): SessionDto[];
  /** Renames a conversation. */
  rename(sessionId: string, title: string): SessionDto;
  /**
   * Deletes a conversation with its messages and images. Refused (session_busy) while one
   * of its turns runs or waits in the queue.
   */
  remove(sessionId: string): void;
  messages(sessionId: string): MessageDto[];
  /** An image a tool returned (by its id), or undefined. */
  toolImage(imageId: string): { mediaType: string; data: Buffer } | undefined;
  send(sessionId: string, text: string, hooks?: TurnHooks): SendResult;
  /** Stops the running turn of this session. Returns false if it has none. */
  stop(sessionId: string): boolean;
  /** The turn of this session the CLI is running now, or null. */
  runningTurn(sessionId: string): string | null;
  subscribe(sessionId: string, listener: (event: SessionEvent) => void): () => void;
  /** Sends a project event to the subscribers of every session of that project. */
  broadcast(projectId: string, event: ProjectEvent): void;
}

export interface SessionServiceDeps {
  db: Database;
  paths: ProjectPaths;
  runner: Runner;
  /** Runs the conversations on Cursor (F22). Without it they cannot be created or sent to. */
  cursorRunner?: Runner;
  queue: TurnQueue;
  /**
   * Runs after every turn, still inside the project's queue slot (no other turn of the
   * project runs meanwhile). Errors are reported to onError and do not fail the turn.
   */
  afterTurn?: (projectId: string) => Promise<void>;
  /** The global agents, read at each turn (F10-01). */
  agents?: () => CliAgents;
  /**
   * Before every turn, inside the project's queue slot: the files the AIs read about the project
   * (its context, F39) are made sure to be there. It must not throw.
   */
  prepareProject?: (projectId: string) => Promise<void>;
  /** A person's enabled connectors for a turn, built in the turn's private folder (F12). */
  connectors?: (userId: string, dir: string) => TurnConnectors;
  /** Every finished turn (push notifications). Must not throw. */
  onTurnFinished?: (projectId: string, sessionId: string, outcome: TurnOutcome) => void;
  onError?: (error: unknown, context: string) => void;
}

interface SessionRow {
  id: string;
  project_id: string;
  title: string | null;
  status: SessionDto['status'];
  provider: Provider;
  claude_session_id: string | null;
  created_at: string;
  last_turn_at: string | null;
}

interface MessageRow {
  id: number;
  session_id: string;
  turn_id: string | null;
  role: MessageDto['role'];
  content: string;
  created_at: string;
}

const MISSING_CONVERSATION = /No conversation found with session ID/;
/** What Cursor's CLI says about a chat it does not have (not checked against a real one). */
const MISSING_CURSOR_CHAT =
  /(chat|conversation|session)[^\n]{0,60}not found|no (such )?(chat|conversation)/i;

/** A failed Cursor turn whose cause was the API key. */
const CURSOR_AUTH_FAILURE =
  /unauthori[sz]ed|authentication|api key|not logged in|invalid (token|credentials)|\b401\b/i;

export function isCursorAuthFailure(outcome: TurnOutcome): boolean {
  if (outcome.status !== 'failed') return false;
  return CURSOR_AUTH_FAILURE.test(`${outcome.stderr}\n${outcome.result?.result ?? ''}`);
}

export const CURSOR_AUTH_FAILED_MESSAGE =
  'Cursor rechazó la sesión o la API key (vencida, revocada o inválida). Un admin puede iniciar sesión de nuevo o poner una API key nueva en Configuración → Cursor.';

/** What the CLI 2.1.332 says when CLAUDE_CODE_OAUTH_TOKEN is expired or invalid. */
const AUTH_FAILURE = /Failed to authenticate|OAuth access token|authentication_failed/i;

/** A failed turn whose cause was the OAuth token (seen in api_retry, result or stderr). */
export function isAuthFailure(outcome: TurnOutcome, sawAuthRetry: boolean): boolean {
  if (outcome.status !== 'failed') return false;
  if (sawAuthRetry) return true;
  return AUTH_FAILURE.test(outcome.result?.result ?? '') || AUTH_FAILURE.test(outcome.stderr);
}

export const AUTH_FAILED_MESSAGE =
  'Claude rechazó el token de la suscripción (CLAUDE_CODE_OAUTH_TOKEN vencido o inválido). Un admin puede iniciar sesión de nuevo desde la app (Configuración → Claude), o generar uno nuevo con claude setup-token y actualizarlo en las variables de Coolify.';

const toSessionDto = (row: SessionRow): SessionDto => ({
  id: row.id,
  projectId: row.project_id,
  title: row.title,
  status: row.status,
  provider: row.provider,
  claudeSessionId: row.claude_session_id,
  createdAt: row.created_at,
  lastTurnAt: row.last_turn_at,
});

function toMessageDto(row: MessageRow): MessageDto {
  const content = messageContentSchema.parse(JSON.parse(row.content));
  return {
    id: row.id,
    sessionId: row.session_id,
    turnId: row.turn_id,
    role: row.role,
    // Rows written before inputs were clipped in the parser.
    content:
      content.kind === 'tool' ? { ...content, input: clipToolInput(content.input) } : content,
    createdAt: row.created_at,
  };
}

/** Title of a conversation from its first message: first line, at most 60 characters. */
export function titleFrom(text: string): string {
  const line = text.trim().split('\n')[0]?.replace(/\s+/g, ' ').trim() ?? '';
  if (line === '') return 'Conversación';
  return line.length > 60 ? `${line.slice(0, 59).trimEnd()}…` : line;
}

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;

export function createSessionService(deps: SessionServiceDeps): SessionService {
  const { db, paths, runner, queue } = deps;
  const listeners = new Map<string, Set<(event: SessionEvent) => void>>();
  /** Running turn per session. */
  const running = new Map<string, { turnId: string; handle: TurnHandle }>();
  /** Turns per session that are running or waiting in the project's queue. */
  const pendingTurns = new Map<string, number>();

  const q = {
    project: db.prepare<[string], { slug: string; status: string }>(
      'SELECT slug, status FROM projects WHERE id = ?',
    ),
    insertSession: db.prepare(
      'INSERT INTO sessions (id, project_id, title, provider) VALUES (?, ?, ?, ?)',
    ),
    // Sessions of an archived project are gone for the API and the socket.
    session: db.prepare<[string], SessionRow>(
      `SELECT s.* FROM sessions s JOIN projects p ON p.id = s.project_id
       WHERE s.id = ? AND p.status != 'archived'`,
    ),
    sessionsOf: db.prepare<[string], SessionRow>(
      `SELECT * FROM sessions WHERE project_id = ?
       ORDER BY COALESCE(last_turn_at, created_at) DESC, created_at DESC, rowid DESC`,
    ),
    setTitle: db.prepare<[string, string]>(
      `UPDATE sessions SET title = ?, updated_at = ${NOW} WHERE id = ?`,
    ),
    deleteSession: db.prepare<[string]>('DELETE FROM sessions WHERE id = ?'),
    firstUserText: db.prepare<[string], { content: string }>(
      "SELECT content FROM messages WHERE session_id = ? AND role = 'user' ORDER BY id LIMIT 1",
    ),
    setStatus: db.prepare(`UPDATE sessions SET status = ?, updated_at = ${NOW} WHERE id = ?`),
    finishTurn: db.prepare(
      `UPDATE sessions SET status = ?, claude_session_id = COALESCE(?, claude_session_id),
         last_turn_at = ${NOW}, updated_at = ${NOW} WHERE id = ?`,
    ),
    clearClaudeSession: db.prepare('UPDATE sessions SET claude_session_id = NULL WHERE id = ?'),
    insertMessage: db.prepare<[string, string | null, string, string]>(
      'INSERT INTO messages (session_id, turn_id, role, content) VALUES (?, ?, ?, ?)',
    ),
    updateMessage: db.prepare<[string, number]>('UPDATE messages SET content = ? WHERE id = ?'),
    message: db.prepare<[number], MessageRow>('SELECT * FROM messages WHERE id = ?'),
    messages: db.prepare<[string], MessageRow>(
      'SELECT * FROM messages WHERE session_id = ? ORDER BY id',
    ),
    insertImage: db.prepare<[string, string, string, Buffer]>(
      'INSERT INTO tool_images (id, session_id, media_type, data) VALUES (?, ?, ?, ?)',
    ),
    image: db.prepare<[string], { media_type: string; data: Buffer }>(
      'SELECT media_type, data FROM tool_images WHERE id = ?',
    ),
  };

  /**
   * A restart kills the running CLI. Its session would stay 'running' and its tool cards
   * "in progress" forever: close them, and say what happened.
   */
  function recoverInterrupted(): void {
    const interrupted = db
      .prepare<[], { id: string }>("SELECT id FROM sessions WHERE status = 'running'")
      .all();
    if (interrupted.length === 0) return;
    const toolRows = db.prepare<[string], MessageRow>(
      "SELECT * FROM messages WHERE session_id = ? AND role = 'tool' ORDER BY id",
    );
    db.transaction(() => {
      for (const { id } of interrupted) {
        for (const row of toolRows.all(id)) {
          const content = messageContentSchema.parse(JSON.parse(row.content));
          if (content.kind !== 'tool' || content.result !== null) continue;
          content.result = {
            isError: true,
            output: '(interrumpida por un reinicio)',
            truncated: false,
          };
          q.updateMessage.run(JSON.stringify(content), row.id);
        }
        q.insertMessage.run(
          id,
          null,
          'system',
          JSON.stringify({
            kind: 'notice',
            level: 'warning',
            code: 'server_restarted',
            message: 'El servidor se reinició mientras corría un turno; ese turno se cortó.',
          } satisfies MessageContent),
        );
        q.setStatus.run('error', id);
      }
    })();
  }
  recoverInterrupted();

  function emit(sessionId: string, event: SessionEvent): void {
    for (const listener of listeners.get(sessionId) ?? []) {
      try {
        listener(event);
      } catch {
        // A broken subscriber must not break the turn.
      }
    }
  }

  function addMessage(
    sessionId: string,
    turnId: string | null,
    role: MessageDto['role'],
    content: MessageContent,
  ): number {
    const info = q.insertMessage.run(sessionId, turnId, role, JSON.stringify(content));
    const id = Number(info.lastInsertRowid);
    publishMessage(sessionId, id);
    return id;
  }

  function publishMessage(sessionId: string, id: number): void {
    const row = q.message.get(id);
    if (row) emit(sessionId, { type: 'message', message: toMessageDto(row) });
  }

  function mustSession(sessionId: string): SessionRow {
    const row = q.session.get(sessionId);
    if (!row) throw new SessionError('session_not_found', 'session not found');
    return row;
  }

  /** Persists the stream of one turn as chat messages, in order. */
  function recorder(sessionId: string, turnId: string) {
    let pending: { messageId: string; text: string } | null = null;
    const tools = new Map<
      string,
      { rowId: number; content: Extract<MessageContent, { kind: 'tool' }> }
    >();

    const flush = (): void => {
      if (pending && pending.text.trim() !== '') {
        addMessage(sessionId, turnId, 'assistant', { kind: 'text', text: pending.text });
      }
      pending = null;
    };

    return {
      flush,
      onEvent(event: StreamEvent): void {
        switch (event.type) {
          case 'session_init': {
            // A connector that did not connect: said in the chat, the turn goes on without it.
            const failed = (event.mcpServers ?? []).filter(
              ({ name, status }) =>
                status !== 'connected' &&
                status !== 'pending' &&
                !(RESERVED_CONNECTOR_NAMES as readonly string[]).includes(name),
            );
            if (failed.length > 0) {
              flush();
              const names = failed.map(({ name }) => `«${name}»`).join(', ');
              addMessage(sessionId, turnId, 'system', {
                kind: 'notice',
                level: 'warning',
                code: 'connector_failed',
                message:
                  failed.length === 1
                    ? `El conector ${names} no se pudo conectar; Claude sigue sin él. Pruébalo en Conectores.`
                    : `Los conectores ${names} no se pudieron conectar; Claude sigue sin ellos. Pruébalos en Conectores.`,
              });
            }
            break;
          }
          case 'text_delta':
            if (pending && pending.messageId !== event.messageId) flush();
            pending ??= { messageId: event.messageId, text: '' };
            pending.text += event.text;
            break;
          case 'tool_use': {
            flush();
            const content: Extract<MessageContent, { kind: 'tool' }> = {
              kind: 'tool',
              toolUseId: event.toolUseId,
              name: event.name,
              summary: event.summary,
              input: event.input,
              result: null,
            };
            tools.set(event.toolUseId, {
              rowId: addMessage(sessionId, turnId, 'tool', content),
              content,
            });
            break;
          }
          case 'tool_result': {
            const tool = tools.get(event.toolUseId);
            if (!tool) break;
            const images = toolImagesOf(event).map(({ mediaType, data }) => {
              const id = randomUUID();
              q.insertImage.run(id, sessionId, mediaType, data);
              return { id, mediaType };
            });
            tool.content.result = {
              isError: event.isError,
              output: event.output,
              truncated: event.truncated,
              ...(images.length > 0 ? { images } : {}),
            };
            q.updateMessage.run(JSON.stringify(tool.content), tool.rowId);
            publishMessage(sessionId, tool.rowId);
            break;
          }
          case 'permission_denied':
            flush();
            addMessage(sessionId, turnId, 'system', {
              kind: 'notice',
              level: 'warning',
              code: 'permission_denied',
              message: `Las reglas bloquearon ${event.toolName}: ${event.summary}`,
            });
            break;
          case 'sandbox_unavailable':
            flush();
            addMessage(sessionId, turnId, 'system', {
              kind: 'notice',
              level: 'error',
              code: 'sandbox_unavailable',
              message:
                'El sandbox de Bash no pudo iniciarse en el pod, así que se detuvo el turno. Revisa el security_opt del contenedor.',
            });
            break;
          default:
            break;
        }
      },
    };
  }

  async function runTurn(
    sessionId: string,
    turnId: string,
    text: string,
    hooks: TurnHooks,
  ): Promise<TurnOutcome> {
    const session = mustSession(sessionId);
    const project = q.project.get(session.project_id);
    if (!project) throw new SessionError('project_not_found', 'project not found');
    const projectDir = paths.projectDir(project.slug);
    await deps.prepareProject?.(session.project_id);

    q.setStatus.run('running', sessionId);
    emit(sessionId, { type: 'turn_started', turnId });

    let sawAuthRetry = false;
    // The conversation's provider (F22). Cursor runs the plain chat: no global agents, connectors
    // or test tools, which are Claude Code features.
    const onCursor = session.provider === 'cursor';
    const turnRunner = onCursor ? deps.cursorRunner : runner;
    const agents = onCursor ? undefined : deps.agents?.();
    const attempt = (resumeSessionId: string | null): Promise<TurnOutcome> => {
      const record = recorder(sessionId, turnId);
      sawAuthRetry = false;
      const { userId } = hooks;
      const connectors = deps.connectors;
      if (!turnRunner) throw new Error('no runner for this provider');
      const handle = turnRunner.runTurn({
        projectDir,
        prompt: text,
        resumeSessionId: resumeSessionId ?? undefined,
        agents,
        agent: hooks.agent,
        connectors:
          !onCursor && userId !== undefined && connectors
            ? (dir) => connectors(userId, dir)
            : undefined,
        onEvent: (event) => {
          if (
            event.type === 'api_retry' &&
            (event.errorStatus === 401 || event.error === 'authentication_failed')
          ) {
            sawAuthRetry = true;
          }
          record.onEvent(event);
          emit(sessionId, { type: 'stream', turnId, event });
        },
      });
      running.set(sessionId, { turnId, handle });
      return handle.done.finally(() => record.flush());
    };

    try {
      if (hooks.beforeTurn) {
        try {
          await hooks.beforeTurn();
        } catch (error) {
          deps.onError?.(error, 'beforeTurn');
          return finish(sessionId, session.project_id, turnId, hooks, {
            status: 'failed',
            exitCode: null,
            signal: null,
            claudeSessionId: null,
            result: null,
            stderr: '',
            warnings: [],
            error: error instanceof Error ? error.message : 'no se pudo preparar el turno',
          });
        }
      }
      if (onCursor && (!deps.cursorRunner || hooks.agent !== undefined)) {
        return await finish(sessionId, session.project_id, turnId, hooks, {
          status: 'failed',
          exitCode: null,
          signal: null,
          claudeSessionId: null,
          result: null,
          stderr: '',
          warnings: [],
          error: deps.cursorRunner
            ? 'los agentes globales solo funcionan con Claude'
            : 'Cursor no está disponible en este pod',
        });
      }
      if (hooks.agent !== undefined && !(agents && hooks.agent in agents)) {
        return await finish(sessionId, session.project_id, turnId, hooks, {
          status: 'failed',
          exitCode: null,
          signal: null,
          claudeSessionId: null,
          result: null,
          stderr: '',
          warnings: [],
          error: `el agente ${hooks.agent} ya no existe`,
        });
      }
      // Read at run time: a message queued during the first turn resumes the id it produced.
      const stored = session.claude_session_id;
      const resumed =
        hooks.agent === undefined && stored !== null && isClaudeSessionId(stored) ? stored : null;
      let outcome = await attempt(resumed);
      if (
        resumed !== null &&
        outcome.status === 'failed' &&
        (onCursor ? MISSING_CURSOR_CHAT : MISSING_CONVERSATION).test(outcome.stderr)
      ) {
        q.clearClaudeSession.run(sessionId);
        addMessage(sessionId, turnId, 'system', {
          kind: 'notice',
          level: 'warning',
          code: 'conversation_reset',
          message:
            'La conversación anterior ya no estaba guardada en el pod; este mensaje empezó una conversación nueva.',
        });
        outcome = await attempt(null);
      }
      const authFailed = onCursor
        ? isCursorAuthFailure(outcome)
        : isAuthFailure(outcome, sawAuthRetry);
      if (authFailed) {
        addMessage(sessionId, turnId, 'system', {
          kind: 'notice',
          level: 'error',
          code: 'auth_failed',
          message: onCursor ? CURSOR_AUTH_FAILED_MESSAGE : AUTH_FAILED_MESSAGE,
        });
      }
      return await finish(sessionId, session.project_id, turnId, hooks, outcome, authFailed);
    } finally {
      running.delete(sessionId);
    }
  }

  /** Records how the turn ended, tells the subscribers and runs the after-turn work. */
  async function finish(
    sessionId: string,
    projectId: string,
    turnId: string,
    hooks: TurnHooks,
    outcome: TurnOutcome,
    /** A more precise notice already explains the failure. */
    explained = false,
  ): Promise<TurnOutcome> {
    if (outcome.status === 'failed' && !explained) {
      addMessage(sessionId, turnId, 'system', {
        kind: 'notice',
        level: 'error',
        code: 'turn_failed',
        message: `El turno falló${outcome.error ? `: ${outcome.error}` : outcome.stderr ? `: ${outcome.stderr.trim().split('\n').at(-1) ?? ''}` : '.'}`,
      });
    }
    addMessage(sessionId, turnId, 'system', {
      kind: 'turn_end',
      status: outcome.status,
      durationMs: outcome.result?.durationMs ?? null,
      numTurns: outcome.result?.numTurns ?? null,
      costUsd: outcome.result?.costUsd ?? null,
    });
    q.finishTurn.run(
      outcome.status === 'failed' || outcome.status === 'sandbox_unavailable' ? 'error' : 'idle',
      outcome.claudeSessionId,
      sessionId,
    );
    emit(sessionId, { type: 'turn_finished', turnId, outcome });
    try {
      deps.onTurnFinished?.(projectId, sessionId, outcome);
    } catch (error) {
      deps.onError?.(error, 'onTurnFinished');
    }
    if (hooks.afterTurn) {
      await hooks.afterTurn(outcome).catch((error: unknown) => {
        deps.onError?.(error, 'turn hook');
      });
    }
    if (deps.afterTurn) {
      await deps.afterTurn(projectId).catch((error: unknown) => {
        deps.onError?.(error, 'afterTurn');
      });
    }
    return outcome;
  }

  return {
    create(projectId, title, provider = DEFAULT_PROVIDER) {
      const project = q.project.get(projectId);
      if (!project) throw new SessionError('project_not_found', 'project not found');
      if (project.status !== 'ready')
        throw new SessionError('project_not_ready', 'project is not ready');
      const id = randomUUID();
      if (provider === 'cursor' && !deps.cursorRunner) {
        throw new SessionError('provider_unavailable', 'Cursor is not available in this pod');
      }
      q.insertSession.run(id, projectId, title ?? null, provider);
      return toSessionDto(mustSession(id));
    },

    get: (sessionId) => {
      const row = q.session.get(sessionId);
      return row ? toSessionDto(row) : undefined;
    },

    listForProject: (projectId) =>
      q.sessionsOf.all(projectId).map((row) => {
        if (row.title !== null) return toSessionDto(row);
        // Conversations from before titles were set: their first message names them.
        const first = q.firstUserText.get(row.id);
        let title: string | null = null;
        if (first) {
          const content = messageContentSchema.safeParse(JSON.parse(first.content));
          if (content.success && content.data.kind === 'text') title = titleFrom(content.data.text);
        }
        return toSessionDto({ ...row, title });
      }),

    rename(sessionId, title) {
      mustSession(sessionId);
      q.setTitle.run(title, sessionId);
      return toSessionDto(mustSession(sessionId));
    },

    remove(sessionId) {
      mustSession(sessionId);
      if (running.has(sessionId) || (pendingTurns.get(sessionId) ?? 0) > 0) {
        throw new SessionError('session_busy', 'the session has a turn running or queued');
      }
      q.deleteSession.run(sessionId);
      emit(sessionId, { type: 'session_deleted' });
    },

    messages(sessionId) {
      mustSession(sessionId);
      return q.messages.all(sessionId).map(toMessageDto);
    },

    toolImage(imageId) {
      const row = q.image.get(imageId);
      return row ? { mediaType: row.media_type, data: row.data } : undefined;
    },

    send(sessionId, text, hooks = {}) {
      const session = mustSession(sessionId);
      if (text.trim() === '') throw new SessionError('empty_message', 'message is empty');
      // A project being re-created or that failed has no folder to run in.
      const project = q.project.get(session.project_id);
      if (!project) throw new SessionError('project_not_found', 'project not found');
      if (project.status !== 'ready')
        throw new SessionError('project_not_ready', 'project is not ready');
      const turnId = randomUUID();
      // A conversation without a title is named after its first message.
      if (session.title === null) q.setTitle.run(titleFrom(text), sessionId);
      addMessage(sessionId, turnId, 'user', { kind: 'text', text });
      // Announce before enqueueing: an idle queue starts the job synchronously.
      const key = session.project_id;
      const position = (queue.isBusy(key) ? 1 : 0) + queue.waiting(key).length;
      emit(sessionId, { type: 'turn_queued', turnId, position });
      pendingTurns.set(sessionId, (pendingTurns.get(sessionId) ?? 0) + 1);
      const job = queue.enqueue(key, () => runTurn(sessionId, turnId, text, hooks));
      const settle = () => {
        const left = (pendingTurns.get(sessionId) ?? 1) - 1;
        if (left === 0) pendingTurns.delete(sessionId);
        else pendingTurns.set(sessionId, left);
      };
      job.promise.then(settle, settle);
      return { turnId, position: job.position, done: job.promise };
    },

    stop(sessionId) {
      const current = running.get(sessionId);
      if (!current) return false;
      current.handle.stop();
      return true;
    },

    runningTurn: (sessionId) => running.get(sessionId)?.turnId ?? null,

    broadcast(projectId, event) {
      for (const row of q.sessionsOf.all(projectId)) emit(row.id, event);
    },

    subscribe(sessionId, listener) {
      const set = listeners.get(sessionId) ?? new Set();
      set.add(listener);
      listeners.set(sessionId, set);
      return () => {
        set.delete(listener);
        if (set.size === 0) listeners.delete(sessionId);
      };
    },
  };
}
