import { type CurrentUser, type CursorCheck, type CursorSession } from '@devpod/shared';
import { useId, useState, type FormEvent } from 'react';
import { useCursorSession } from '../hooks/useCursorSession.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { Field, inputClass } from './Field.js';
import { Icon } from './Icon.js';

const KEY_TEXT = {
  saved: 'Hay una API key guardada desde la app.',
  environment: 'Hay una API key en la variable CURSOR_API_KEY del pod.',
  none: 'No hay una API key.',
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

const primary =
  'rounded-xl bg-emerald-500/20 px-4 py-2.5 font-medium text-emerald-200 ring-1 ring-emerald-500/40 hover:bg-emerald-500/30 disabled:opacity-50';
const quiet = 'rounded-xl px-4 py-2.5 text-zinc-300 ring-1 ring-zinc-800 hover:bg-zinc-900';

/**
 * Cursor, the second AI provider (F22), for admins. It signs in with the account, like the
 * Claude sign-in: the server runs `cursor-agent login`, the person opens the link and approves.
 * An API key is the alternative. Neither is shown again once saved.
 */
export function CursorPage({ user }: { user: CurrentUser }) {
  if (user.role !== 'admin') {
    return (
      <div className="h-full overflow-y-auto">
        <p className="mx-auto max-w-2xl px-4 py-8 text-sm text-zinc-500">
          Solo un admin puede cambiar la sesión de Cursor.
        </p>
      </div>
    );
  }
  return <CursorAdminPage />;
}

function CursorAdminPage() {
  const cursor = useCursorSession();
  const [signingOut, setSigningOut] = useState(false);
  const [forgetting, setForgetting] = useState(false);
  const { state } = cursor;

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
        {state.status === 'loading' && (
          <p className="text-sm text-zinc-500" aria-busy="true">
            Cargando…
          </p>
        )}
        {state.status === 'error' && (
          <p role="alert" className="text-sm text-red-400">
            {state.message}
          </p>
        )}
        {state.status === 'ready' && (
          <>
            <Current session={state.session} />
            <Account
              session={state.session}
              cursor={cursor}
              onSignOut={() => setSigningOut(true)}
            />
            <KeySection
              session={state.session}
              cursor={cursor}
              onForget={() => setForgetting(true)}
            />
          </>
        )}
        {cursor.actionError && cursor.actionError.field === undefined && (
          <p role="alert" className="text-sm break-words text-red-400">
            {cursor.actionError.text}
          </p>
        )}
      </div>
      {signingOut && (
        <ConfirmDialog
          title="¿Cerrar la sesión de Cursor?"
          confirmLabel="Cerrar sesión"
          busyLabel="Cerrando…"
          busy={cursor.busy}
          error={cursor.actionError?.text ?? null}
          onConfirm={() => void cursor.signOut().then((ok) => ok && setSigningOut(false))}
          onCancel={() => setSigningOut(false)}
        >
          <p>
            Las conversaciones de Cursor dejan de responder hasta que inicies sesión otra vez (o
            haya una API key). No se borra ninguna conversación.
          </p>
        </ConfirmDialog>
      )}
      {forgetting && (
        <ConfirmDialog
          title="¿Olvidar la API key guardada?"
          confirmLabel="Olvidar"
          busyLabel="Olvidando…"
          busy={cursor.busy}
          error={cursor.actionError?.text ?? null}
          onConfirm={() => void cursor.forgetKey().then((ok) => ok && setForgetting(false))}
          onCancel={() => setForgetting(false)}
        >
          <p>
            Se borra la key guardada. Si el pod tiene la variable CURSOR_API_KEY o hay una sesión
            iniciada se usa eso; si no, las conversaciones de Cursor dejan de responder.
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}

function Current({ session }: { session: CursorSession }) {
  const ready = session.installed && (session.signedIn || session.key.source !== 'none');
  const heading = session.signedIn
    ? 'Sesión iniciada con tu cuenta'
    : session.key.source !== 'none'
      ? 'Con API key'
      : 'Sin sesión ni API key';
  return (
    <section aria-label="Estado de Cursor" className="rounded-2xl p-4 ring-1 ring-zinc-800">
      <p className="flex items-center gap-2 font-medium">
        <Icon
          name={ready ? 'check' : 'key'}
          className={`size-4 ${ready ? 'text-emerald-400' : 'text-amber-300'}`}
        />
        {heading}
      </p>
      <p className="mt-1 text-sm text-zinc-400">
        {ready
          ? 'Las conversaciones de Cursor pueden responder.'
          : 'Las conversaciones de Cursor no pueden responder todavía.'}
      </p>
      {!session.installed && (
        <p className="mt-1 text-sm text-amber-300">
          El programa de Cursor (<span className="font-mono">cursor-agent</span>) no está instalado
          en el pod. Hay que construir la imagen con INSTALL_CURSOR=1 (ver la guía).
        </p>
      )}
    </section>
  );
}

function Account({
  session,
  cursor,
  onSignOut,
}: {
  session: CursorSession;
  cursor: ReturnType<typeof useCursorSession>;
  onSignOut: () => void;
}) {
  const { login } = session;
  const start = (
    <button
      type="button"
      onClick={() => void cursor.startLogin()}
      disabled={cursor.busy || !session.installed}
      className={primary}
    >
      Iniciar sesión con Cursor
    </button>
  );
  return (
    <section aria-label="Cuenta de Cursor" className="space-y-3">
      <h3 className="font-medium">Con tu cuenta</h3>
      <p className="text-sm text-zinc-500">
        Sin API key: abres un enlace, apruebas en Cursor y la sesión queda guardada en el pod.
      </p>
      {login.status === 'idle' && (
        <div className="flex flex-wrap gap-2">
          {start}
          {session.signedIn && (
            <button type="button" onClick={onSignOut} className={quiet}>
              Cerrar la sesión de Cursor
            </button>
          )}
        </div>
      )}
      {login.status === 'starting' && (
        <div className="space-y-3">
          <p className="text-sm text-zinc-400" aria-busy="true">
            Preparando el inicio de sesión…
          </p>
          <CancelButton cursor={cursor} />
        </div>
      )}
      {login.status === 'awaiting_approval' && (
        <div className="space-y-3 rounded-2xl p-4 ring-1 ring-zinc-800">
          <p className="text-sm text-zinc-300">
            <span className="font-medium">1.</span> Abre el enlace, inicia sesión en Cursor y
            aprueba.
          </p>
          <a
            href={login.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-emerald-300 ring-1 ring-zinc-800 hover:bg-zinc-900"
          >
            <Icon name="external" className="size-4" />
            Abrir Cursor
          </a>
          <p className="text-sm text-zinc-400" aria-busy="true">
            <span className="font-medium">2.</span> Esta pantalla se actualiza sola cuando apruebes.
          </p>
          <CancelButton cursor={cursor} />
        </div>
      )}
      {login.status === 'done' && (
        <p role="status" className="text-sm text-emerald-300">
          Listo: la sesión de Cursor quedó iniciada. Ya puedes abrir conversaciones con Cursor.
        </p>
      )}
      {login.status === 'failed' && (
        <div className="space-y-3">
          <p role="alert" className="text-sm text-red-400">
            {login.error}
          </p>
          {start}
        </div>
      )}
    </section>
  );
}

function CancelButton({ cursor }: { cursor: ReturnType<typeof useCursorSession> }) {
  return (
    <button type="button" onClick={() => void cursor.cancelLogin()} className={quiet}>
      Cancelar
    </button>
  );
}

function KeySection({
  session,
  cursor,
  onForget,
}: {
  session: CursorSession;
  cursor: ReturnType<typeof useCursorSession>;
  onForget: () => void;
}) {
  const uid = useId();
  const [key, setKey] = useState('');
  const fieldError = cursor.actionError?.field === 'key' ? cursor.actionError.text : undefined;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (await cursor.saveKey(key.trim())) setKey('');
  }

  return (
    <details
      className="group rounded-2xl ring-1 ring-zinc-800"
      open={session.key.source !== 'none'}
    >
      <summary className="cursor-pointer list-none px-4 py-3 text-sm text-zinc-300 select-none">
        O usar una API key en vez de iniciar sesión
      </summary>
      <form
        onSubmit={(event) => void save(event)}
        className="space-y-4 border-t border-zinc-800 p-4"
      >
        <p className="text-sm text-zinc-400">{KEY_TEXT[session.key.source]}</p>
        <Field
          id={`${uid}-key`}
          label="API key de Cursor"
          error={fieldError}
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
        {cursor.check && (
          <p role="status" className={`text-sm ${CHECK_TEXT[cursor.check].color}`}>
            {CHECK_TEXT[cursor.check].text}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={cursor.busy || key.trim() === ''} className={primary}>
            {cursor.busy ? 'Guardando…' : 'Guardar y probar'}
          </button>
          {session.key.source === 'saved' && (
            <button type="button" onClick={onForget} className={quiet}>
              Olvidar la key guardada
            </button>
          )}
        </div>
      </form>
    </details>
  );
}
