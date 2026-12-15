import { useState, type FormEvent } from 'react';
import { isLoginError, loginErrorMessages, type AuthMode } from '@devpod/shared';
import { ApiError } from '../api.js';

/** The error a Google login came back with (?login_error=), once: the URL is cleaned. */
export function takeLoginError(): string | null {
  const params = new URLSearchParams(window.location.search);
  const code = params.get('login_error');
  if (code === null) return null;
  window.history.replaceState(null, '', window.location.pathname + window.location.hash);
  return isLoginError(code) ? loginErrorMessages[code] : loginErrorMessages.failed;
}

export function LoginPage(props: {
  modes: readonly AuthMode[];
  onLogin: (password: string) => Promise<void>;
}) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [googleError] = useState(takeLoginError);
  const [busy, setBusy] = useState(false);
  const usesPassword = props.modes.includes('password');
  const usesGoogle = props.modes.includes('google');

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await props.onLogin(password);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo contactar al servidor.');
      setBusy(false);
    }
  }

  return (
    <main className="pt-safe pb-safe flex min-h-dvh items-center justify-center p-6">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex items-center gap-3">
          <img src="/favicon.svg" alt="" className="size-10" />
          <div>
            <h1 className="text-xl font-semibold tracking-tight">DevPod</h1>
            <p className="text-sm text-zinc-500">Claude Code en tu servidor</p>
          </div>
        </div>
        {googleError && (
          <p role="alert" className="mb-4 rounded-xl bg-red-950/40 p-3 text-sm text-red-300">
            {googleError}
          </p>
        )}
        {usesGoogle && (
          <a
            href="/api/auth/google"
            className="flex w-full items-center justify-center gap-3 rounded-xl bg-zinc-100 py-3 font-medium text-zinc-900 hover:bg-white"
          >
            <span
              aria-hidden="true"
              className="grid size-6 place-items-center rounded-full bg-zinc-900 text-xs font-bold text-zinc-100"
            >
              G
            </span>
            Entrar con Google
          </a>
        )}
        {usesGoogle && usesPassword && (
          <p className="my-5 flex items-center gap-3 text-xs text-zinc-500 before:h-px before:flex-1 before:bg-zinc-800 after:h-px after:flex-1 after:bg-zinc-800">
            o con la contraseña
          </p>
        )}
        {usesPassword ? (
          <form onSubmit={submit} className="space-y-4">
            <label className="block">
              <span className="mb-1.5 block text-sm text-zinc-400">Contraseña</span>
              <input
                type="password"
                autoComplete="current-password"
                autoFocus={!usesGoogle}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                aria-invalid={error !== null}
                aria-describedby={error ? 'login-error' : undefined}
                className="w-full rounded-xl bg-zinc-900 px-3 py-3 text-base ring-1 ring-zinc-800 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
              />
            </label>
            {error && (
              <p id="login-error" role="alert" className="text-sm text-red-400">
                {error}
              </p>
            )}
            <button
              type="submit"
              disabled={busy || password === ''}
              className="w-full rounded-xl bg-emerald-500 py-3 font-medium text-emerald-950 disabled:opacity-50"
            >
              {busy ? 'Entrando…' : 'Entrar'}
            </button>
          </form>
        ) : usesGoogle ? null : (
          <p className="rounded-xl bg-zinc-900 p-4 text-sm text-zinc-300 ring-1 ring-zinc-800">
            Este pod está protegido con Cloudflare Access. Ábrelo desde su dominio para iniciar
            sesión con tu cuenta.
          </p>
        )}
      </div>
    </main>
  );
}
