import { useState } from 'react';
import type { CurrentUser } from '@devpod/shared';
import { ApiError } from '../api.js';
import { usePush } from '../hooks/usePush.js';
import { Icon } from './Icon.js';
import { roleLabels, UserBadge } from './UsersPage.js';

const explain: Record<string, string> = {
  unsupported:
    'Este navegador no recibe notificaciones. En iPhone, agrega DevPod a la pantalla de inicio y ábrela desde ahí.',
  denied:
    'Bloqueaste las notificaciones de DevPod. Actívalas en los ajustes del navegador para este sitio.',
  off: 'Te avisamos cuando Claude termina un turno, aunque la app esté cerrada.',
  on: 'Recibirás un aviso cuando Claude termine un turno. El aviso solo dice el proyecto y cómo terminó.',
};

const quiet =
  'rounded-xl px-4 py-2.5 text-sm text-zinc-300 ring-1 ring-zinc-700 hover:bg-zinc-900 disabled:opacity-50';

/**
 * Who is signed in, the notices of this device and signing out (F40): what was the bell and the
 * door of the headers.
 */
export function AccountSection({
  user,
  onLogout,
}: {
  user: CurrentUser;
  onLogout: (() => void) | undefined;
}) {
  const push = usePush();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function run(action: () => Promise<unknown>, done?: string) {
    setBusy(true);
    setMessage(null);
    try {
      await action();
      if (done) setMessage(done);
    } catch (error) {
      setMessage(
        error instanceof ApiError || error instanceof Error
          ? error.message
          : 'No se pudo completar.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-2xl space-y-8 px-4 py-6 lg:px-6 lg:py-8">
        <div>
          <h2 className="text-lg font-semibold">Mi cuenta</h2>
          <div className="mt-4 flex items-center gap-3 rounded-xl p-4 ring-1 ring-zinc-800">
            <UserBadge user={user} className="size-11 text-sm" />
            <div className="min-w-0">
              <p className="truncate font-medium text-zinc-100">{user.name || user.email}</p>
              {user.email && user.name && (
                <p className="truncate text-sm text-zinc-500">{user.email}</p>
              )}
              <p className="text-xs text-zinc-500">{roleLabels[user.role]}</p>
            </div>
          </div>
        </div>

        <section aria-label="Notificaciones">
          <h3 className="text-base font-semibold">Notificaciones de este dispositivo</h3>
          <p className="mt-1 text-sm text-zinc-500">
            {push.state === 'loading' ? 'Revisando…' : explain[push.state]}
          </p>
          {message && (
            <p role="status" className="mt-2 text-sm text-zinc-300">
              {message}
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            {push.state === 'off' && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void run(push.enable)}
                className="rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-medium text-emerald-950 disabled:opacity-50"
              >
                {busy ? 'Activando…' : 'Activar notificaciones'}
              </button>
            )}
            {push.state === 'on' && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void run(push.test, 'Enviada. Si la app está abierta, no se muestra.')
                  }
                  className={quiet}
                >
                  Enviar una de prueba
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void run(push.disable)}
                  className={quiet}
                >
                  Desactivar
                </button>
              </>
            )}
          </div>
        </section>

        {onLogout && (
          <section aria-label="Sesión">
            <h3 className="text-base font-semibold">Sesión</h3>
            <button
              type="button"
              onClick={onLogout}
              className="mt-3 flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm text-zinc-200 ring-1 ring-zinc-700 hover:bg-zinc-900"
            >
              <Icon name="logout" className="size-4" />
              Cerrar sesión
            </button>
          </section>
        )}
      </div>
    </div>
  );
}
