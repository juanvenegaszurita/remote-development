import { claudeSessionSchema, type ClaudeSession } from '@devpod/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api.js';

const URL = '/api/claude/session';
/** While a sign-in is running the server's state changes by itself. */
const POLL_MS = 1500;

export type ClaudeSessionState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; session: ClaudeSession };

const messageOf = (error: unknown) =>
  error instanceof ApiError
    ? error.message
    : 'No se pudo contactar al servidor. Revisa tu conexión.';

/**
 * The Claude sign-in of the pod (F19): its state, and the steps of the sign-in. The server
 * runs `claude setup-token`; here only the link, the state and the code travel.
 */
export function useClaudeSession() {
  const [state, setState] = useState<ClaudeSessionState>({ status: 'loading' });
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const alive = useRef(true);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    api(URL, claudeSessionSchema, { signal: controller.signal }).then(
      (session) => setState({ status: 'ready', session }),
      (error: unknown) => {
        if (!controller.signal.aborted) setState({ status: 'error', message: messageOf(error) });
      },
    );
    return () => controller.abort();
  }, [version]);

  const loginStatus = state.status === 'ready' ? state.session.login.status : null;
  useEffect(() => {
    if (
      loginStatus !== 'starting' &&
      loginStatus !== 'verifying' &&
      loginStatus !== 'awaiting_code'
    ) {
      return;
    }
    const timer = setInterval(reload, POLL_MS);
    return () => clearInterval(timer);
  }, [loginStatus, reload]);

  /** One step: the server answers with the new state. */
  const act = useCallback(async (path: string, method: string, body?: unknown) => {
    setBusy(true);
    setActionError(null);
    try {
      const session = await api(path, claudeSessionSchema, {
        method,
        ...(body === undefined ? {} : { body }),
      });
      if (alive.current) setState({ status: 'ready', session });
      return true;
    } catch (error) {
      if (alive.current) setActionError(messageOf(error));
      return false;
    } finally {
      if (alive.current) setBusy(false);
    }
  }, []);

  return {
    state,
    busy,
    actionError,
    reload,
    start: () => act('/api/claude/login', 'POST'),
    submit: (code: string) => act('/api/claude/login/code', 'POST', { code }),
    cancel: () => act('/api/claude/login', 'DELETE'),
    forget: () => act('/api/claude/token', 'DELETE'),
  };
}
