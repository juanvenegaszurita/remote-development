import { useEffect, useRef, type ReactNode } from 'react';

/** A modal question with a dangerous action. Escape or the backdrop cancel. */
export function ConfirmDialog(props: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  busyLabel: string;
  busy: boolean;
  /** The confirm button waits (for example until a name is typed). */
  confirmDisabled?: boolean;
  /** `primary` for a harmless choice (switching branch); danger, red, is the default. */
  tone?: 'danger' | 'primary';
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  const { busy, onCancel } = props;
  useEffect(() => {
    // The safe choice has the focus.
    cancel.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onCancel]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-4 sm:items-center"
      onClick={() => !busy && onCancel()}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        className="pb-safe max-h-[90dvh] w-full max-w-sm overflow-y-auto rounded-2xl bg-zinc-900 p-5 ring-1 ring-zinc-700"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id="confirm-title" className="font-semibold text-zinc-100">
          {props.title}
        </h2>
        <div className="mt-2 text-sm text-zinc-400">{props.children}</div>
        {props.error && (
          <p role="alert" className="mt-3 text-sm text-red-300">
            {props.error}
          </p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <button
            ref={cancel}
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="rounded-xl px-4 py-2.5 text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={props.onConfirm}
            disabled={busy || props.confirmDisabled === true}
            className={`rounded-xl px-4 py-2.5 font-medium ring-1 disabled:opacity-50 ${
              props.tone === 'primary'
                ? 'bg-emerald-500/20 text-emerald-200 ring-emerald-500/40 hover:bg-emerald-500/30'
                : 'bg-red-500/20 text-red-200 ring-red-500/40 hover:bg-red-500/30'
            }`}
          >
            {busy ? props.busyLabel : props.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
