import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import {
  serverMessageSchema,
  SOCKET_CLOSE_GONE,
  SOCKET_CLOSE_SESSION_GONE,
  SOCKET_CLOSE_UNAUTHORIZED,
  type ClientMessage,
} from '@devpod/shared';
import { z } from 'zod';
import { api, ApiError } from '../api.js';
import { notifyUnauthorized } from '../authEvents.js';
import { DEV_VERSION, WEB_VERSION } from '../version.js';
import { chatReducer, initialChatState } from '../chat/state.js';
import {
  notifyDeploy,
  notifyDiff,
  notifyUsage,
  notifyProjectsChanged,
  notifySessionsChanged,
  notifyWorkflow,
} from '../projectEvents.js';

export type Connection = 'connecting' | 'open' | 'reconnecting';

const socketUrl = (sessionId: string) =>
  `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/sessions/${encodeURIComponent(sessionId)}/ws${
    // A browser cannot set headers on a WebSocket: it says its version in the address (F37).
    WEB_VERSION === DEV_VERSION ? '' : `?v=${encodeURIComponent(WEB_VERSION)}`
  }`;

/** Backoff between reconnection attempts: 1 s, 2 s, 4 s... up to 15 s. */
export const retryDelay = (attempt: number) => Math.min(15_000, 1000 * 2 ** attempt);

export { SOCKET_CLOSE_UNAUTHORIZED as CLOSE_UNAUTHORIZED };

/**
 * What to do when the socket closes. A refused upgrade (401) reaches the browser only as a
 * close before open, so that case asks the API whether the access is still there.
 */
export function afterClose(
  code: number,
  opened: boolean,
): 'unauthorized' | 'gone' | 'session_gone' | 'check' | 'retry' {
  if (code === SOCKET_CLOSE_UNAUTHORIZED) return 'unauthorized';
  if (code === SOCKET_CLOSE_GONE) return 'gone';
  if (code === SOCKET_CLOSE_SESSION_GONE) return 'session_gone';
  return opened ? 'retry' : 'check';
}

/** True if the API says the access ended (the caller stops reconnecting). */
async function accessEnded(): Promise<boolean> {
  try {
    await api('/api/auth/me', z.unknown());
    return false;
  } catch (error) {
    return error instanceof ApiError && error.status === 401;
  }
}

/**
 * The live chat of one session over its WebSocket. Reconnects on its own; every
 * (re)connection starts with a snapshot, so nothing is lost while offline.
 */
export function useSession(sessionId: string | null) {
  const [state, dispatch] = useReducer(chatReducer, initialChatState);
  // Tagged with its session: a new session starts as 'connecting' without a reset.
  const [link, setLink] = useState<{ sessionId: string; status: Connection } | null>(null);
  const socket = useRef<WebSocket | null>(null);
  /** Messages typed before the socket opened (e.g. the first one of a new session). */
  const outbox = useRef<ClientMessage[]>([]);
  /** Project of the open session, from its snapshot (for project-wide events). */
  const projectId = useRef<string | null>(null);

  useEffect(() => {
    if (sessionId === null) return;
    let closed = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const connect = () => {
      const ws = new WebSocket(socketUrl(sessionId));
      let opened = false;
      socket.current = ws;
      ws.onopen = () => {
        opened = true;
        attempt = 0;
        setLink({ sessionId, status: 'open' });
        for (const message of outbox.current.splice(0)) ws.send(JSON.stringify(message));
      };
      ws.onmessage = (event: MessageEvent<unknown>) => {
        if (typeof event.data !== 'string') return;
        let data: unknown;
        try {
          data = JSON.parse(event.data);
        } catch {
          return;
        }
        const frame = serverMessageSchema.safeParse(data);
        if (frame.success) {
          if (frame.data.type === 'diff_updated' && projectId.current !== null) {
            notifyDiff(projectId.current, frame.data.diff);
          }
          if (frame.data.type === 'deploy_status' && projectId.current !== null) {
            notifyDeploy(projectId.current, frame.data.deploy);
          }
          if (frame.data.type === 'workflow_updated' && projectId.current !== null) {
            notifyWorkflow(projectId.current, frame.data.workflow);
          }
          if (frame.data.type === 'stream' && frame.data.event.type === 'rate_limit') notifyUsage();
          if (frame.data.type === 'snapshot') projectId.current = frame.data.session.projectId;
          dispatch(frame.data);
        } else console.warn('frame inválido del servidor', frame.error.issues);
      };
      ws.onclose = (event: CloseEvent) => {
        if (socket.current === ws) socket.current = null;
        if (closed) return;
        setLink({ sessionId, status: 'reconnecting' });
        const retry = () => {
          if (!closed) timer = setTimeout(connect, retryDelay(attempt++));
        };
        switch (afterClose(event.code, opened)) {
          case 'unauthorized':
            notifyUnauthorized();
            return;
          case 'gone':
            // The project was archived (here or on another device): the list drops it.
            notifyProjectsChanged();
            return;
          case 'session_gone':
            // The conversation was deleted (maybe on another device): the chat opens another.
            if (projectId.current !== null) notifySessionsChanged(projectId.current);
            return;
          case 'check':
            void accessEnded().then((ended) => (ended ? notifyUnauthorized() : retry()));
            return;
          case 'retry':
            retry();
        }
      };
    };

    connect();
    return () => {
      closed = true;
      clearTimeout(timer);
      socket.current?.close(1000, 'leaving');
      socket.current = null;
    };
  }, [sessionId]);

  const post = useCallback((message: ClientMessage) => {
    const ws = socket.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
    else outbox.current.push(message);
  }, []);

  const send = useCallback((text: string) => post({ type: 'user_message', text }), [post]);
  const stop = useCallback(() => post({ type: 'stop' }), [post]);
  const dismissError = useCallback(() => dispatch({ type: 'dismiss_error' }), []);

  const connection: Connection =
    link !== null && link.sessionId === sessionId ? link.status : 'connecting';
  // Until the new session's snapshot arrives, show nothing of the previous one.
  const current =
    state.session !== null && state.session.id === sessionId ? state : initialChatState;

  return { state: current, connection, send, stop, dismissError };
}
