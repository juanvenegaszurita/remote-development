import { useCallback, useEffect, useRef, useState } from 'react';
import { sessionDtoSchema, type Provider, type SessionDto } from '@devpod/shared';
import { z } from 'zod';
import { api, ApiError } from '../api.js';
import {
  notifySessionsChanged,
  onOpenSession,
  onSessionsChanged,
  openSession,
  preferredSession,
} from '../projectEvents.js';

export const SESSION_POLL_MS = 4000;

const sessionsUrl = (projectId: string) =>
  `/api/projects/${encodeURIComponent(projectId)}/sessions`;
const sessionUrl = (sessionId: string) => `/api/sessions/${encodeURIComponent(sessionId)}`;

const listSessions = (projectId: string, signal?: AbortSignal) =>
  api(sessionsUrl(projectId), z.array(sessionDtoSchema), signal ? { signal } : {});

async function latest(projectId: string, signal?: AbortSignal): Promise<string | null> {
  try {
    return (await listSessions(projectId, signal))[0]?.id ?? null;
  } catch {
    return null;
  }
}

async function createSession(projectId: string, provider?: Provider): Promise<string> {
  // Claude is the default: the body only names a provider when it is another one.
  const session = await api(sessionsUrl(projectId), sessionDtoSchema, {
    method: 'POST',
    body: provider === undefined || provider === 'claude' ? {} : { provider },
  });
  return session.id;
}

export type ProjectSessionState =
  | { status: 'loading' }
  | { status: 'ready'; sessionId: string | null }
  | { status: 'error'; message: string };

/**
 * The conversations of a project and the one shown: at first the one with the latest
 * activity (or the one asked for with openSession), created on the first message.
 */
export function useProjectSession(projectId: string, enabled: boolean) {
  const [state, setState] = useState<ProjectSessionState>({ status: 'loading' });
  const [sessions, setSessions] = useState<SessionDto[]>([]);
  const current = useRef<string | null>(null);
  const shownId = state.status === 'ready' ? state.sessionId : null;
  useEffect(() => {
    current.current = shownId;
  }, [shownId]);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    listSessions(projectId, controller.signal).then(
      (list) => {
        setSessions(list);
        // A feature's chat asked to be shown ("Ver en el chat"), if it still exists.
        const wanted = preferredSession(projectId);
        const id = list.some((s) => s.id === wanted) ? wanted : list[0]?.id;
        setState({ status: 'ready', sessionId: id ?? null });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setState({
          status: 'error',
          message: error instanceof ApiError ? error.message : 'No se pudo cargar la conversación.',
        });
      },
    );
    return () => controller.abort();
  }, [projectId, enabled]);

  /** Reads the list again; if the one shown is gone, shows the latest (or none). */
  const reloadList = useCallback(async () => {
    let list: SessionDto[];
    try {
      list = await listSessions(projectId);
    } catch {
      return;
    }
    setSessions(list);
    const shown = current.current;
    if (shown !== null && !list.some((s) => s.id === shown)) {
      setState({ status: 'ready', sessionId: list[0]?.id ?? null });
    }
  }, [projectId]);

  useEffect(() => {
    if (!enabled) return;
    const stopOpen = onOpenSession(projectId, (sessionId) => {
      setState({ status: 'ready', sessionId });
      void reloadList();
    });
    const stopChanged = onSessionsChanged(projectId, () => void reloadList());
    return () => {
      stopOpen();
      stopChanged();
    };
  }, [projectId, enabled, reloadList]);

  // Another device may open the first conversation: look for it until there is one.
  const waiting = enabled && state.status === 'ready' && state.sessionId === null;
  useEffect(() => {
    if (!waiting) return;
    const controller = new AbortController();
    const timer = setInterval(() => {
      void latest(projectId, controller.signal).then((id) => {
        if (id !== null && !controller.signal.aborted) {
          setState({ status: 'ready', sessionId: id });
          void reloadList();
        }
      });
    }, SESSION_POLL_MS);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [projectId, waiting, reloadList]);

  /** The latest conversation, or a new one if the project has none (first message). */
  const ensure = useCallback(async () => {
    const id = (await latest(projectId)) ?? (await createSession(projectId));
    setState({ status: 'ready', sessionId: id });
    void reloadList();
    return id;
  }, [projectId, reloadList]);

  /** Starts a new conversation and makes it the current one. */
  const create = useCallback(
    async (provider?: Provider) => {
      const id = await createSession(projectId, provider);
      // It stays the shown one when the chat mounts again.
      openSession(projectId, id);
      return id;
    },
    [projectId],
  );

  /** Shows another conversation of the project. */
  const select = useCallback((sessionId: string) => openSession(projectId, sessionId), [projectId]);

  const rename = useCallback(async (sessionId: string, title: string) => {
    const updated = await api(sessionUrl(sessionId), sessionDtoSchema, {
      method: 'PATCH',
      body: { title },
    });
    setSessions((list) => list.map((s) => (s.id === updated.id ? updated : s)));
  }, []);

  /** Deletes a conversation; if it was the one shown, the latest other one is shown. */
  const remove = useCallback(
    async (sessionId: string) => {
      await api(sessionUrl(sessionId), z.unknown(), { method: 'DELETE' });
      notifySessionsChanged(projectId);
    },
    [projectId],
  );

  return { state, sessions, create, ensure, select, rename, remove, reloadList };
}
