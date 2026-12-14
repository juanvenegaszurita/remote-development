import { useState } from 'react';
import { ApiError } from '../api.js';
import { usePush } from '../hooks/usePush.js';
import { Icon } from './Icon.js';

const explain: Record<string, string> = {
  unsupported:
    'Este navegador no recibe notificaciones. En iPhone, agrega DevPod a la pantalla de inicio y ábrela desde ahí.',
  denied:
    'Bloqueaste las notificaciones de DevPod. Actívalas en los ajustes del navegador para este sitio.',
  off: 'Te avisamos cuando Claude termina un turno, aunque la app esté cerrada.',
  on: 'Recibirás un aviso cuando Claude termine un turno. El aviso solo dice el proyecto y cómo terminó.',
};

/** Bell in the header: turns push notices of this device on or off. */
export function NotificationsButton({ className }: { className: string }) {
  const push = usePush();
  const [open, setOpen] = useState(false);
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
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Notificaciones"
        title="Notificaciones"
        className={className}
      >
        <span className="relative">
          <Icon name="bell" className="size-5" />
          {push.state === 'on' && (
            <span
              className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-emerald-400"
              aria-hidden="true"
            />
          )}
        </span>
      </button>
      {open && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-4 sm:items-center"
          onClick={() => !busy && setOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="push-title"
            className="pb-safe w-full max-w-sm rounded-2xl bg-zinc-900 p-5 ring-1 ring-zinc-700"
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="push-title" className="font-semibold text-zinc-100">
              Notificaciones
            </h2>
            <p className="mt-2 text-sm text-zinc-400">
              {push.state === 'loading' ? 'Revisando…' : explain[push.state]}
            </p>
            {message && (
              <p role="status" className="mt-2 text-sm text-zinc-300">
                {message}
              </p>
            )}
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setOpen(false)}
                disabled={busy}
                className="rounded-xl px-4 py-2 text-sm text-zinc-300 hover:bg-zinc-800"
              >
                Cerrar
              </button>
              {push.state === 'on' && (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void run(push.disable)}
                    className="rounded-xl px-4 py-2 text-sm text-zinc-300 ring-1 ring-zinc-700 hover:bg-zinc-800 disabled:opacity-50"
                  >
                    Desactivar
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void run(push.test, 'Enviada. Si la app está abierta, no se muestra.')
                    }
                    className="rounded-xl bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-900 disabled:opacity-50"
                  >
                    Probar
                  </button>
                </>
              )}
              {push.state === 'off' && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void run(push.enable)}
                  className="rounded-xl bg-emerald-500 px-4 py-2 text-sm font-medium text-zinc-950 disabled:opacity-50"
                >
                  {busy ? 'Activando…' : 'Activar'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
