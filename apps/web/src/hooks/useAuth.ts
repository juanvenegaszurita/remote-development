import { useCallback, useEffect, useState } from 'react';
import { z } from 'zod';
import { authModeSchema, meSchema, type AuthMode, type CurrentUser } from '@devpod/shared';
import { api, ApiError } from '../api.js';
import { onUnauthorized } from '../authEvents.js';

const modesSchema = z.array(authModeSchema);
const unauthorizedSchema = z.object({ modes: modesSchema });

export type AuthState =
  | { status: 'loading' }
  | { status: 'in'; modes: AuthMode[]; user: CurrentUser }
  | { status: 'out'; modes: AuthMode[] }
  | { status: 'error'; message: string };

async function fetchAuth(): Promise<AuthState> {
  try {
    const me = await api('/api/auth/me', meSchema);
    return { status: 'in', modes: me.modes, user: me.user };
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      const body = unauthorizedSchema.safeParse(error.body);
      return { status: 'out', modes: body.success ? body.data.modes : ['password'] };
    }
    return { status: 'error', message: 'No se pudo contactar al servidor.' };
  }
}

export function useAuth() {
  const [state, setState] = useState<AuthState>({ status: 'loading' });

  useEffect(() => {
    let live = true;
    void fetchAuth().then((next) => {
      if (live) setState(next);
    });
    // Any 401 from the API or the chat socket: re-check, and show the login if it ended.
    const stop = onUnauthorized(() => {
      void fetchAuth().then((next) => {
        if (live) setState(next);
      });
    });
    return () => {
      live = false;
      stop();
    };
  }, []);

  const retry = useCallback(async () => setState(await fetchAuth()), []);

  const login = useCallback(async (password: string) => {
    await api('/api/auth/login', z.undefined(), { method: 'POST', body: { password } });
    setState(await fetchAuth());
  }, []);

  const loginWithCode = useCallback(async (email: string, code: string) => {
    await api('/api/auth/email/login', z.undefined(), { method: 'POST', body: { email, code } });
    setState(await fetchAuth());
  }, []);

  const logout = useCallback(async () => {
    await api('/api/auth/logout', z.undefined(), { method: 'POST' }).catch(() => undefined);
    setState(await fetchAuth());
  }, []);

  return { state, login, loginWithCode, logout, retry };
}
