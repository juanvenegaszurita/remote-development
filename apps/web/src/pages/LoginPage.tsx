import { useState, type FormEvent } from 'react';
import { ApiError } from '../api.js';

export function LoginPage(props: {
  modes: readonly ('password' | 'cloudflare')[];
  onLogin: (password: string) => Promise<void>;
}) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const usesPassword = props.modes.includes('password');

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
        {usesPassword ? (
          <form onSubmit={submit} className="space-y-4">
            <label className="block">
              <span className="mb-1.5 block text-sm text-zinc-400">Contraseña</span>
              <input
                type="password"
                autoComplete="current-password"
                autoFocus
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
        ) : (
          <p className="rounded-xl bg-zinc-900 p-4 text-sm text-zinc-300 ring-1 ring-zinc-800">
            Este pod está protegido con Cloudflare Access. Ábrelo desde su dominio para iniciar
            sesión con tu cuenta.
          </p>
        )}
      </div>
    </main>
  );
}
