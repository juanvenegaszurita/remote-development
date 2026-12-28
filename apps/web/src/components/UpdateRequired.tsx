import { useEffect, useRef, useState } from 'react';
import { applyUpdate, markUpdateAttempt, mayReloadByItself } from '../update.js';

/** Seconds before the app updates by itself. */
export const UPDATE_COUNTDOWN = 5;

/**
 * Covers the whole app when a newer version is being served (F37): nothing under it can be used,
 * and it cannot be closed. It updates by itself after a few seconds (and saves what was being
 * edited or written); the button does it now.
 */
export function UpdateRequired() {
  const [seconds, setSeconds] = useState(UPDATE_COUNTDOWN);
  const [busy, setBusy] = useState(false);
  // A reload that did not bring the new version must not repeat forever.
  const [automatic] = useState(() => mayReloadByItself());

  const update = () => {
    setBusy(true);
    markUpdateAttempt();
    void applyUpdate();
  };
  const run = useRef(update);
  useEffect(() => {
    run.current = update;
  });

  useEffect(() => {
    if (!automatic || busy) return;
    const timer = setInterval(() => setSeconds((left) => Math.max(0, left - 1)), 1000);
    return () => clearInterval(timer);
  }, [automatic, busy]);
  // The count reached zero: update (once; `busy` stops the count).
  useEffect(() => {
    if (automatic && !busy && seconds === 0) run.current();
  }, [automatic, busy, seconds]);

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="update-title"
      className="fixed inset-0 z-[100] grid place-items-center bg-zinc-950 p-6"
    >
      <div className="w-full max-w-sm text-center">
        <h1 id="update-title" className="text-lg font-semibold text-zinc-100">
          Hay una versión nueva
        </h1>
        <p className="mt-2 text-sm text-zinc-400">
          Esta pantalla usa una versión anterior de DevPod y ya no se puede seguir usando. Se
          actualiza para continuar; lo que estabas escribiendo se conserva.
        </p>
        <button
          type="button"
          onClick={update}
          disabled={busy}
          className="mt-5 w-full rounded-xl bg-emerald-500 px-4 py-3 font-medium text-emerald-950 disabled:opacity-60"
        >
          {busy ? 'Actualizando…' : 'Actualizar ahora'}
        </button>
        <p role="status" className="mt-3 text-xs text-zinc-500">
          {busy
            ? 'Un momento…'
            : automatic
              ? `Se actualiza solo en ${seconds} s.`
              : 'No se pudo actualizar solo. Pulsa el botón; si sigue igual, cierra y vuelve a abrir la app.'}
        </p>
      </div>
    </div>
  );
}
