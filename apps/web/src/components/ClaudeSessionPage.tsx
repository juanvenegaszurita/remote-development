import { CLAUDE_LOGIN_CODE, type ClaudeLoginState, type ClaudeSession } from '@devpod/shared';
import { useId, useState, type FormEvent } from 'react';
import type { CurrentUser } from '@devpod/shared';
import { useClaudeSession } from '../hooks/useClaudeSession.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { Field, inputClass } from './Field.js';
import { expiryText } from './GithubPage.js';
import { Icon } from './Icon.js';

const SOURCE_TEXT = {
  login: 'Iniciaste sesión desde la app.',
  environment: 'Viene de la variable CLAUDE_CODE_OAUTH_TOKEN del pod.',
  none: 'Todavía no hay una sesión de Claude: los chats no pueden responder.',
} as const;

const primary =
  'rounded-xl bg-emerald-500/20 px-4 py-2.5 font-medium text-emerald-200 ring-1 ring-emerald-500/40 hover:bg-emerald-500/30 disabled:opacity-50';
const quiet = 'rounded-xl px-4 py-2.5 text-zinc-300 ring-1 ring-zinc-800 hover:bg-zinc-900';

/**
 * Sign in with Claude from the app (F19), for admins: the token of the subscription is the one
 * of the whole pod. The server runs `claude setup-token`; the person opens the link, signs in
 * with their Claude account and pastes the code Claude shows.
 */
export function ClaudeSessionPage({ user }: { user: CurrentUser }) {
  if (user.role !== 'admin') {
    return (
      <div className="h-full overflow-y-auto">
        <p className="mx-auto max-w-2xl px-4 py-8 text-sm text-zinc-500">
          Solo un admin puede cambiar la sesión de Claude del pod.
        </p>
      </div>
    );
  }
  return <ClaudeSessionAdmin />;
}

function ClaudeSessionAdmin() {
  const claude = useClaudeSession();
  const [forgetting, setForgetting] = useState(false);
  const { state } = claude;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-2xl space-y-6 px-4 py-6 lg:px-6 lg:py-8">
        <div>
          <h2 className="text-lg font-semibold">Sesión de Claude</h2>
          <p className="mt-1 text-sm text-zinc-500">
            Los chats de todos los proyectos usan la suscripción de Claude con la que se inicia
            sesión aquí. El token se guarda cifrado en el servidor y no se vuelve a mostrar.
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
            <Flow login={state.session.login} claude={claude} />
            {state.session.token.source === 'login' &&
              state.session.login.status !== 'verifying' && (
                <div>
                  <button type="button" onClick={() => setForgetting(true)} className={quiet}>
                    Olvidar la sesión guardada
                  </button>
                </div>
              )}
          </>
        )}
        {claude.actionError && (
          <p role="alert" className="text-sm text-red-400">
            {claude.actionError}
          </p>
        )}
      </div>
      {forgetting && (
        <ConfirmDialog
          title="¿Olvidar la sesión guardada?"
          confirmLabel="Olvidar"
          busyLabel="Olvidando…"
          busy={claude.busy}
          error={claude.actionError}
          onConfirm={() => void claude.forget().then((ok) => ok && setForgetting(false))}
          onCancel={() => setForgetting(false)}
        >
          <p>
            Se borra el token guardado. Si el pod tiene la variable CLAUDE_CODE_OAUTH_TOKEN se usa
            esa; si no, los chats dejan de responder hasta que inicies sesión otra vez.
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}

function Current({ session }: { session: ClaudeSession }) {
  const { source, expiresAt } = session.token;
  const expiry = expiryText(expiresAt);
  return (
    <section aria-label="Sesión actual" className="rounded-2xl p-4 ring-1 ring-zinc-800">
      <p className="flex items-center gap-2 font-medium">
        <Icon
          name={source === 'none' ? 'key' : 'check'}
          className={`size-4 ${source === 'none' ? 'text-amber-300' : 'text-emerald-400'}`}
        />
        {source === 'none' ? 'Sin sesión' : 'Sesión activa'}
      </p>
      <p className="mt-1 text-sm text-zinc-400">{SOURCE_TEXT[source]}</p>
      {source !== 'none' && <p className={`mt-1 text-sm ${expiry.color}`}>{expiry.text}</p>}
    </section>
  );
}

function Flow({
  login,
  claude,
}: {
  login: ClaudeLoginState;
  claude: ReturnType<typeof useClaudeSession>;
}) {
  const start = (
    <button
      type="button"
      onClick={() => void claude.start()}
      disabled={claude.busy}
      className={primary}
    >
      Iniciar sesión con Claude
    </button>
  );
  switch (login.status) {
    case 'idle':
      return <div>{start}</div>;
    case 'starting':
      return (
        <div className="space-y-3">
          <p className="text-sm text-zinc-400" aria-busy="true">
            Preparando el inicio de sesión…
          </p>
          <CancelButton claude={claude} />
        </div>
      );
    case 'awaiting_code':
      return <AwaitingCode url={login.url} claude={claude} />;
    case 'verifying':
      return (
        <div className="space-y-3">
          <p className="text-sm text-zinc-400" aria-busy="true">
            Verificando el código con Claude…
          </p>
          <CancelButton claude={claude} />
        </div>
      );
    case 'done':
      return (
        <p role="status" className="text-sm text-emerald-300">
          Listo: la sesión de Claude quedó iniciada. Los próximos mensajes ya la usan.
        </p>
      );
    case 'failed':
      return (
        <div className="space-y-3">
          <p role="alert" className="text-sm text-red-400">
            {login.error}
          </p>
          {start}
        </div>
      );
  }
}

function CancelButton({ claude }: { claude: ReturnType<typeof useClaudeSession> }) {
  return (
    <button type="button" onClick={() => void claude.cancel()} className={quiet}>
      Cancelar
    </button>
  );
}

function AwaitingCode({
  url,
  claude,
}: {
  url: string;
  claude: ReturnType<typeof useClaudeSession>;
}) {
  const uid = useId();
  const [code, setCode] = useState('');
  const trimmed = code.trim();
  const valid = CLAUDE_LOGIN_CODE.test(trimmed);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (valid) void claude.submit(trimmed);
  }

  return (
    <form onSubmit={submit} className="space-y-4 rounded-2xl p-4 ring-1 ring-zinc-800">
      <div>
        <p className="text-sm text-zinc-300">
          <span className="font-medium">1.</span> Abre el enlace e inicia sesión con tu cuenta de
          Claude.
        </p>
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-2 inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-emerald-300 ring-1 ring-zinc-800 hover:bg-zinc-900"
        >
          <Icon name="external" className="size-4" />
          Abrir Claude
        </a>
      </div>
      <Field
        id={`${uid}-code`}
        label="2. Pega aquí el código que te muestra Claude"
        hint="Cópialo completo, con lo que va después del #."
        error={code !== '' && !valid ? 'Ese código no parece completo.' : undefined}
      >
        <input
          id={`${uid}-code`}
          value={code}
          onChange={(event) => setCode(event.target.value)}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          aria-invalid={code !== '' && !valid}
          className={`${inputClass} font-mono`}
        />
      </Field>
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={!valid || claude.busy} className={primary}>
          Enviar código
        </button>
        <CancelButton claude={claude} />
      </div>
    </form>
  );
}
