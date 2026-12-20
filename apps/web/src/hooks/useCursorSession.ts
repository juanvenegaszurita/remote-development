import { cursorCheckSchema, cursorSessionSchema, type CursorSession } from '@devpod/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { type CursorCheck } from '@devpod/shared';
import { api, ApiError } from '../api.js';
import { notifyUsage } from '../projectEvents.js';

const SESSION_URL = '/api/cursor/session';
/** While a sign-in is running, the CLI ends by itself when the person approves. */
const POLL_MS = 1500;

export type CursorSessionState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; session: CursorSession };

const messageOf = (error: unknown) =>
  error instanceof ApiError
    ? error.message
    : 'No se pudo contactar al servidor. Revisa tu conexión.';

/**
 * The Cursor account and API key of the pod (F22, F23): its state, the sign-in with the
 * account (the server runs the CLI; only the link and the state travel) and the API key.
 */
export function useCursorSession() {
  const [state, setState] = useState<CursorSessionState>({ status: 'loading' });
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<{
    text: string;
    field?: string | undefined;
  } | null>(null);
  const [check, setCheck] = useState<CursorCheck['check'] | null>(null);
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
    api(SESSION_URL, cursorSessionSchema, { signal: controller.signal }).then(
      (session) => setState({ status: 'ready', session }),
      (error: unknown) => {
        if (!controller.signal.aborted) setState({ status: 'error', message: messageOf(error) });
      },
    );
    return () => controller.abort();
  }, [version]);

  const loginStatus = state.status === 'ready' ? state.session.login.status : null;
  const signedIn = state.status === 'ready' ? state.session.signedIn : null;
  useEffect(() => {
    if (loginStatus !== 'starting' && loginStatus !== 'awaiting_approval') return;
    const timer = setInterval(reload, POLL_MS);
    return () => clearInterval(timer);
  }, [loginStatus, reload]);

  // The conversation picker offers Cursor as soon as the account is signed in.
  const previous = useRef<boolean | null>(null);
  useEffect(() => {
    if (signedIn !== null && previous.current !== null && previous.current !== signedIn) {
      notifyUsage();
    }
    previous.current = signedIn;
  }, [signedIn]);

  /** One step: the server answers with the new state. */
  const act = useCallback(async (path: string, method: string, body?: unknown) => {
    setBusy(true);
    setActionError(null);
    try {
      const session = await api(path, cursorSessionSchema, {
        method,
        ...(body === undefined ? {} : { body }),
      });
      if (alive.current) setState({ status: 'ready', session });
      return true;
    } catch (error) {
      if (alive.current) {
        setActionError({
          text: messageOf(error),
          field: error instanceof ApiError ? error.field : undefined,
        });
      }
      return false;
    } finally {
      if (alive.current) setBusy(false);
    }
  }, []);

  const saveKey = useCallback(async (key: string) => {
    setBusy(true);
    setActionError(null);
    setCheck(null);
    try {
      const saved = await api('/api/cursor/key', cursorCheckSchema, {
        method: 'PUT',
        body: { key },
      });
      if (alive.current) {
        setState({ status: 'ready', session: saved.session });
        setCheck(saved.check);
      }
      notifyUsage();
      return true;
    } catch (error) {
      if (alive.current) {
        setActionError({
          text: messageOf(error),
          field: error instanceof ApiError ? error.field : undefined,
        });
      }
      return false;
    } finally {
      if (alive.current) setBusy(false);
    }
  }, []);

  return {
    state,
    busy,
    actionError,
    check,
    reload,
    startLogin: () => act('/api/cursor/login', 'POST'),
    cancelLogin: () => act('/api/cursor/login', 'DELETE'),
    signOut: () => act('/api/cursor/account', 'DELETE'),
    saveKey,
    forgetKey: async () => {
      const ok = await act('/api/cursor/key', 'DELETE');
      if (ok) {
        setCheck(null);
        notifyUsage();
      }
      return ok;
    },
  };
}
