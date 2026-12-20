import {
  cursorCheckSchema,
  cursorSessionSchema,
  type CurrentUser,
  type CursorCheck,
  type CursorSession,
} from '@devpod/shared';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api.js';
import { notifyUsage } from '../projectEvents.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { Field, inputClass } from './Field.js';
import { Icon } from './Icon.js';

const SESSION_URL = '/api/cursor/session';
const KEY_URL = '/api/cursor/key';

const message = (error: unknown) =>
  error instanceof ApiError
    ? error.message
    : 'No se pudo contactar al servidor. Revisa tu conexión.';

const SOURCE_TEXT = {
  saved: 'Guardada desde la app: se usa en las conversaciones de Cursor.',
  environment: 'Viene de la variable CURSOR_API_KEY del pod.',
  none: 'Todavía no hay una API key: las conversaciones de Cursor no pueden responder.',
} as const;

const CHECK_TEXT: Record<CursorCheck['check'], { text: string; color: string }> = {
  ok: { text: 'Cursor la aceptó.', color: 'text-emerald-300' },
  failed: {
    text: 'Se guardó, pero Cursor no confirmó que sea válida. Prueba una conversación nueva con Cursor; si falla, revisa la key.',
    color: 'text-amber-300',
  },
  unavailable: {
    text: 'Se guardó, pero el programa de Cursor no está instalado en el pod, así que no se pudo probar.',
    color: 'text-amber-300',
  },
};

/**
 * The Cursor API key (F22), for admins: the second AI provider next to Claude. The key is
 * kept encrypted by the server and never shown again.
 */
export function CursorPage({ user }: { user: CurrentUser }) {
  if (user.role !== 'admin') {
    return (
      <div className="h-full overflow-y-auto">
        <p className="mx-auto max-w-2xl px-4 py-8 text-sm text-zinc-500">
          Solo un admin puede cambiar la API key de Cursor.
        </p>
      </div>
    );
  }
  return <CursorAdminPage />;
}

function CursorAdminPage() {
  const uid = useId();
  const [session, setSession] = useState<CursorSession | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; field?: string | undefined } | null>(null);
  const [check, setCheck] = useState<CursorCheck['check'] | null>(null);
  const [removing, setRemoving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    api(SESSION_URL, cursorSessionSchema, { signal: controller.signal }).then(setSession, (err) => {
      if (!controller.signal.aborted) setLoadError(message(err));
    });
    return () => controller.abort();
  }, []);

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setCheck(null);
    try {
      const saved = await api(KEY_URL, cursorCheckSchema, {
        method: 'PUT',
        body: { key: key.trim() },
      });
      setSession(saved.session);
      setCheck(saved.check);
      setKey('');
      // The conversation picker offers Cursor from now on.
      notifyUsage();
    } catch (err) {
      setError({ text: message(err), field: err instanceof ApiError ? err.field : undefined });
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    try {
      setSession(await api(KEY_URL, cursorSessionSchema, { method: 'DELETE' }));
      setCheck(null);
      setRemoving(false);
      notifyUsage();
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
          <h2 className="text-lg font-semibold">Cursor</h2>
          <p className="mt-1 text-sm text-zinc-500">
            Además de Claude, una conversación puede correr en Cursor. Se elige al crearla (Nueva
            conversación con Cursor). Cursor trabaja en el chat y en los archivos del proyecto; los
            agentes globales, las orquestaciones, el flujo Spec-Driven, los conectores y las pruebas
            en el navegador siguen siendo de Claude.
          </p>
        </div>
        {loadError && (
          <p role="alert" className="text-sm text-red-400">
            {loadError}
          </p>
        )}
        {session && (
          <section aria-label="Estado de Cursor" className="rounded-2xl p-4 ring-1 ring-zinc-800">
            <p className="flex items-center gap-2 font-medium">
              <Icon
                name={session.key.source !== 'none' && session.installed ? 'check' : 'key'}
                className={`size-4 ${session.key.source !== 'none' && session.installed ? 'text-emerald-400' : 'text-amber-300'}`}
              />
              {session.key.source === 'none' ? 'Sin API key' : 'Con API key'}
            </p>
            <p className="mt-1 text-sm text-zinc-400">{SOURCE_TEXT[session.key.source]}</p>
            {!session.installed && (
              <p className="mt-1 text-sm text-amber-300">
                El programa de Cursor (<span className="font-mono">cursor-agent</span>) no está
                instalado en el pod. Hay que construir la imagen con INSTALL_CURSOR=1 (ver la guía).
              </p>
            )}
          </section>
        )}
        <form onSubmit={(event) => void save(event)} className="space-y-4">
          <Field
            id={`${uid}-key`}
            label="API key de Cursor"
            error={error?.field === 'key' ? error.text : undefined}
            hint="La creas en tu cuenta de Cursor (cursor.com/dashboard → Integrations). Se guarda cifrada y no se vuelve a mostrar."
          >
            <input
              id={`${uid}-key`}
              type="password"
              value={key}
              onChange={(event) => setKey(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              className={`${inputClass} font-mono`}
            />
          </Field>
          {error && error.field !== 'key' && (
            <p role="alert" className="text-sm break-words text-red-400">
              {error.text}
            </p>
          )}
          {check && (
            <p role="status" className={`text-sm ${CHECK_TEXT[check].color}`}>
              {CHECK_TEXT[check].text}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={busy || key.trim() === ''}
              className="rounded-xl bg-emerald-500/20 px-4 py-2.5 font-medium text-emerald-200 ring-1 ring-emerald-500/40 hover:bg-emerald-500/30 disabled:opacity-50"
            >
              {busy ? 'Guardando…' : 'Guardar y probar'}
            </button>
            {session?.key.source === 'saved' && (
              <button
                type="button"
                onClick={() => setRemoving(true)}
                className="rounded-xl px-4 py-2.5 text-zinc-300 ring-1 ring-zinc-800 hover:bg-zinc-900"
              >
                Olvidar la key guardada
              </button>
            )}
          </div>
        </form>
      </div>
      {removing && (
        <ConfirmDialog
          title="¿Olvidar la API key guardada?"
          confirmLabel="Olvidar"
          busyLabel="Olvidando…"
          busy={busy}
          error={error?.text ?? null}
          onConfirm={() => void remove()}
          onCancel={() => setRemoving(false)}
        >
          <p>
            Se borra la key guardada. Si el pod tiene la variable CURSOR_API_KEY se usa esa; si no,
            las conversaciones de Cursor dejan de responder.
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}
