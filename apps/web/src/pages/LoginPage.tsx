import { useState, type FormEvent } from 'react';
import { LOGIN_CODE_LENGTH, type AuthMode } from '@devpod/shared';
import { z } from 'zod';
import { api, ApiError } from '../api.js';

const message = (err: unknown) =>
  err instanceof ApiError ? err.message : 'No se pudo contactar al servidor.';

const inputClass =
  'w-full rounded-xl bg-zinc-900 px-3 py-3 text-base ring-1 ring-zinc-800 focus:ring-2 focus:ring-emerald-500 focus:outline-none';
const primaryClass =
  'w-full rounded-xl bg-emerald-500 py-3 font-medium text-emerald-950 disabled:opacity-50';

export function LoginPage(props: {
  modes: readonly AuthMode[];
  onLogin: (password: string) => Promise<void>;
  onCodeLogin: (email: string, code: string) => Promise<void>;
}) {
  const usesPassword = props.modes.includes('password');
  const usesEmail = props.modes.includes('email');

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
        {usesEmail && <EmailCodeLogin onCodeLogin={props.onCodeLogin} />}
        {usesEmail && usesPassword && (
          <p className="my-5 flex items-center gap-3 text-xs text-zinc-500 before:h-px before:flex-1 before:bg-zinc-800 after:h-px after:flex-1 after:bg-zinc-800">
            o con la contraseña
          </p>
        )}
        {usesPassword && <PasswordLogin onLogin={props.onLogin} autoFocus={!usesEmail} />}
        {!usesEmail && !usesPassword && (
          <p className="rounded-xl bg-zinc-900 p-4 text-sm text-zinc-300 ring-1 ring-zinc-800">
            Este pod está protegido con Cloudflare Access. Ábrelo desde su dominio para iniciar
            sesión con tu cuenta.
          </p>
        )}
      </div>
    </main>
  );
}

/** Email first, then the code that arrives there (F11-03). */
function EmailCodeLogin({
  onCodeLogin,
}: {
  onCodeLogin: (email: string, code: string) => Promise<void>;
}) {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function requestCode() {
    await api('/api/auth/email/code', z.undefined(), { method: 'POST', body: { email } });
  }

  async function submitEmail(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await requestCode();
      setStep('code');
      setNotice(null);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  async function submitCode(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onCodeLogin(email, code);
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  }

  async function resend() {
    setError(null);
    try {
      await requestCode();
      setNotice('Si pasaron 30 segundos desde el anterior, te llega un código nuevo.');
    } catch (err) {
      setError(message(err));
    }
  }

  if (step === 'email') {
    return (
      <form onSubmit={submitEmail} className="space-y-4">
        <label className="block">
          <span className="mb-1.5 block text-sm text-zinc-400">Correo</span>
          <input
            type="email"
            autoComplete="email"
            autoFocus
            required
            placeholder="tu@correo.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={error !== null}
            className={inputClass}
          />
        </label>
        {error && (
          <p role="alert" className="text-sm text-red-400">
            {error}
          </p>
        )}
        <button type="submit" disabled={busy || email.trim() === ''} className={primaryClass}>
          {busy ? 'Enviando…' : 'Enviarme un código'}
        </button>
      </form>
    );
  }

  return (
    <form onSubmit={submitCode} className="space-y-4">
      <p className="text-sm text-zinc-300">
        Si <span className="font-medium text-zinc-100">{email.trim().toLowerCase()}</span> tiene
        acceso, le llegó un código de {LOGIN_CODE_LENGTH} dígitos. Revisa también el spam.
      </p>
      <label className="block">
        <span className="mb-1.5 block text-sm text-zinc-400">Código</span>
        <input
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
          required
          pattern={`\\d{${LOGIN_CODE_LENGTH}}`}
          maxLength={LOGIN_CODE_LENGTH}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          aria-invalid={error !== null}
          className={`${inputClass} text-center font-mono text-2xl tracking-[0.5em]`}
        />
      </label>
      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}
      {notice && <p className="text-sm text-zinc-400">{notice}</p>}
      <button
        type="submit"
        disabled={busy || code.length !== LOGIN_CODE_LENGTH}
        className={primaryClass}
      >
        {busy ? 'Entrando…' : 'Entrar con el código'}
      </button>
      <div className="flex justify-between text-sm">
        <button
          type="button"
          onClick={() => {
            setStep('email');
            setCode('');
            setError(null);
          }}
          className="text-zinc-400 hover:text-zinc-200"
        >
          Usar otro correo
        </button>
        <button
          type="button"
          onClick={() => void resend()}
          className="text-emerald-400 hover:text-emerald-300"
        >
          Reenviar código
        </button>
      </div>
    </form>
  );
}

function PasswordLogin({
  onLogin,
  autoFocus,
}: {
  onLogin: (password: string) => Promise<void>;
  autoFocus: boolean;
}) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onLogin(password);
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <label className="block">
        <span className="mb-1.5 block text-sm text-zinc-400">Contraseña</span>
        <input
          type="password"
          autoComplete="current-password"
          autoFocus={autoFocus}
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          aria-invalid={error !== null}
          aria-describedby={error ? 'login-error' : undefined}
          className={inputClass}
        />
      </label>
      {error && (
        <p id="login-error" role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}
      <button type="submit" disabled={busy || password === ''} className={primaryClass}>
        {busy ? 'Entrando…' : 'Entrar'}
      </button>
    </form>
  );
}
