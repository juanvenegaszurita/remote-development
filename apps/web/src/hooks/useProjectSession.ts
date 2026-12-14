import { useCallback, useEffect, useState } from 'react';
import { sessionDtoSchema } from '@devpod/shared';
import { z } from 'zod';
import { api, ApiError } from '../api.js';
import { onOpenSession, openSession, preferredSession } from '../projectEvents.js';

export const SESSION_POLL_MS = 4000;

const sessionsUrl = (projectId: string) =>
  `/api/projects/${encodeURIComponent(projectId)}/sessions`;

async function latest(projectId: string, signal?: AbortSignal): Promise<string | null> {
  try {
    const sessions = await api(
      sessionsUrl(projectId),
      z.array(sessionDtoSchema),
      signal ? { signal } : {},
    );
    return sessions[0]?.id ?? null;
  } catch {
    return null;
  }
}

async function createSession(projectId: string): Promise<string> {
  const session = await api(sessionsUrl(projectId), sessionDtoSchema, { method: 'POST', body: {} });
  return session.id;
}

export type ProjectSessionState =
  | { status: 'loading' }
  | { status: 'ready'; sessionId: string | null }
  | { status: 'error'; message: string };

/** The conversation shown for a project: its latest session, created on the first message. */
export function useProjectSession(projectId: string, enabled: boolean) {
  const [state, setState] = useState<ProjectSessionState>({ status: 'loading' });

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    api(`/api/projects/${encodeURIComponent(projectId)}/sessions`, z.array(sessionDtoSchema), {
      signal: controller.signal,
    }).then(
      (sessions) => {
        // A feature's chat asked to be shown ("Ver en el chat"), if it still exists.
        const wanted = preferredSession(projectId);
        const id = sessions.some((s) => s.id === wanted) ? wanted : sessions[0]?.id;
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
    const stop = onOpenSession(projectId, (sessionId) => setState({ status: 'ready', sessionId }));
    return () => {
      controller.abort();
      stop();
    };
  }, [projectId, enabled]);

  // Another device may open the first conversation: look for it until there is one.
  const waiting = enabled && state.status === 'ready' && state.sessionId === null;
  useEffect(() => {
    if (!waiting) return;
    const controller = new AbortController();
    const timer = setInterval(() => {
      void latest(projectId, controller.signal).then((id) => {
        if (id !== null && !controller.signal.aborted) setState({ status: 'ready', sessionId: id });
      });
    }, SESSION_POLL_MS);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [projectId, waiting]);

  /** The latest conversation, or a new one if the project has none (first message). */
  const ensure = useCallback(async () => {
    const id = (await latest(projectId)) ?? (await createSession(projectId));
    setState({ status: 'ready', sessionId: id });
    return id;
  }, [projectId]);

  /** Starts a new conversation and makes it the current one. */
  const create = useCallback(async () => {
    const id = await createSession(projectId);
    // It stays the shown one when the chat mounts again.
    openSession(projectId, id);
    setState({ status: 'ready', sessionId: id });
    return id;
  }, [projectId]);

  return { state, create, ensure };
}
