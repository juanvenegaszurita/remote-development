import {
  coolifyCheckSchema,
  coolifyConnectionSchema,
  type CoolifyConnection,
  type CurrentUser,
} from '@devpod/shared';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { Field, inputClass } from './Field.js';
import { Icon } from './Icon.js';

const URL = '/api/coolify/connection';

const message = (error: unknown) =>
  error instanceof ApiError
    ? error.message
    : 'No se pudo contactar al servidor. Revisa tu conexión.';

const SOURCE_TEXT = {
  saved: 'Conectado desde la app: DevPod puede crear apps y bases de datos en Coolify.',
  environment:
    'Viene de las variables COOLIFY_API_* del pod: solo sirve para seguir los deploys. Conecta un token de escritura para crear apps.',
  none: 'Todavía no hay conexión con Coolify.',
} as const;

/**
 * The Coolify connection (F20), for admins: its address and a token with write permission. The
 * token is checked against Coolify, kept encrypted by the server and never shown again.
 */
export function CoolifyPage({ user }: { user: CurrentUser }) {
  if (user.role !== 'admin') {
    return (
      <div className="h-full overflow-y-auto">
        <p className="mx-auto max-w-2xl px-4 py-8 text-sm text-zinc-500">
          Solo un admin puede conectar Coolify.
        </p>
      </div>
    );
  }
  return <CoolifyAdminPage />;
}

function CoolifyAdminPage() {
  const uid = useId();
  const [connection, setConnection] = useState<CoolifyConnection | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [address, setAddress] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; field?: string | undefined } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    api(URL, coolifyConnectionSchema, { signal: controller.signal }).then(
      (current) => {
        setConnection(current);
        if (current.url) setAddress(current.url);
      },
      (err: unknown) => {
        if (!controller.signal.aborted) setLoadError(message(err));
      },
    );
    return () => controller.abort();
  }, []);

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const checked = await api(URL, coolifyCheckSchema, {
        method: 'PUT',
        body: { url: address.trim(), token: token.trim() },
      });
      setConnection(checked.connection);
      setToken('');
      setNotice(
        `Conectado. Coolify ve ${checked.servers} ${checked.servers === 1 ? 'servidor' : 'servidores'}.`,
      );
    } catch (err) {
      setError({ text: message(err), field: err instanceof ApiError ? err.field : undefined });
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    try {
      setConnection(await api(URL, coolifyConnectionSchema, { method: 'DELETE' }));
      setNotice(null);
      setRemoving(false);
    } catch (err) {
      setError({ text: message(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-2xl space-y-6 px-4 py-6 lg:px-6 lg:py-8">
        <div>
          <h2 className="text-lg font-semibold">Coolify</h2>
          <p className="mt-1 text-sm text-zinc-500">
            Con un token de Coolify, DevPod crea la app de cada repo (y sus bases de datos) desde
            Repos, en la edición del proyecto. El token se guarda cifrado y no se vuelve a mostrar.
          </p>
        </div>
        {loadError && (
          <p role="alert" className="text-sm text-red-400">
            {loadError}
          </p>
        )}
        {connection && (
          <section aria-label="Conexión actual" className="rounded-2xl p-4 ring-1 ring-zinc-800">
            <p className="flex items-center gap-2 font-medium">
              <Icon
                name={connection.canWrite ? 'check' : 'key'}
                className={`size-4 ${connection.canWrite ? 'text-emerald-400' : 'text-amber-300'}`}
              />
              {connection.configured ? 'Coolify conectado' : 'Sin conexión'}
            </p>
            <p className="mt-1 text-sm text-zinc-400">{SOURCE_TEXT[connection.source]}</p>
            {connection.url && (
              <p className="mt-1 font-mono text-sm break-all text-zinc-500">{connection.url}</p>
            )}
          </section>
        )}
        <form onSubmit={(event) => void save(event)} className="space-y-4">
          <Field
            id={`${uid}-url`}
            label="Dirección de Coolify"
            error={error?.field === 'url' ? error.text : undefined}
            hint="Por ejemplo https://coolify.tudominio.cl"
          >
            <input
              id={`${uid}-url`}
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              inputMode="url"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              className={inputClass}
            />
          </Field>
          <Field
            id={`${uid}-token`}
            label="Token de Coolify"
            error={error?.field === 'token' ? error.text : undefined}
            hint="En Coolify: Keys & Tokens → API tokens. Marca read, write, deploy y read:sensitive (este último para leer la URL de las bases de datos que cree)."
          >
            <input
              id={`${uid}-token`}
              type="password"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              className={`${inputClass} font-mono`}
            />
          </Field>
          <p className="rounded-xl bg-amber-950/40 p-3 text-sm text-amber-200 ring-1 ring-amber-500/30">
            Este token puede crear, cambiar y borrar todo en tu Coolify, y no se puede limitar a
            unas apps. DevPod solo crea e inicia; igual, créalo solo para esto y revócalo si ya no
            lo usas.
          </p>
          {error && !error.field && (
            <p role="alert" className="text-sm break-words text-red-400">
              {error.text}
            </p>
          )}
          {notice && (
            <p role="status" className="text-sm text-emerald-300">
              {notice}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={busy || address.trim() === '' || token.trim() === ''}
              className="rounded-xl bg-emerald-500/20 px-4 py-2.5 font-medium text-emerald-200 ring-1 ring-emerald-500/40 hover:bg-emerald-500/30 disabled:opacity-50"
            >
              {busy ? 'Comprobando…' : 'Comprobar y guardar'}
            </button>
            {connection?.source === 'saved' && (
              <button
                type="button"
                onClick={() => setRemoving(true)}
                className="rounded-xl px-4 py-2.5 text-zinc-300 ring-1 ring-zinc-800 hover:bg-zinc-900"
              >
                Quitar el token guardado
              </button>
            )}
          </div>
        </form>
      </div>
      {removing && (
        <ConfirmDialog
          title="¿Quitar el token de Coolify?"
          confirmLabel="Quitar"
          busyLabel="Quitando…"
          busy={busy}
          error={error?.text ?? null}
          onConfirm={() => void remove()}
          onCancel={() => setRemoving(false)}
        >
          <p>
            DevPod ya no podrá crear apps. Las que existen siguen como están; si el pod tiene
            COOLIFY_API_* se usan para seguir los deploys.
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}
