import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * A modal window over the page: Escape, the backdrop or Cerrar close it. It goes to the end of
 * `body`, so it can open from inside a form; a form inside it must stop its submit event,
 * which React still passes up to the form that opened it.
 */
export function Modal(props: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  /** While something is being sent, it does not close. */
  busy?: boolean;
  /** Wider for reading. */
  wide?: boolean;
  /** Most of the screen: for something to browse. */
  large?: boolean;
}) {
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const { busy, onClose } = props;

  useEffect(() => {
    const before = document.activeElement;
    // The first field, or the window itself, so the screen reader starts at the title.
    const first = panel.current?.querySelector<HTMLElement>('input, select, textarea');
    (first ?? panel.current)?.focus();
    return () => {
      if (before instanceof HTMLElement) before.focus();
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-4 sm:items-center"
      onClick={() => !busy && onClose()}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`pb-safe flex max-h-full w-full flex-col rounded-2xl bg-zinc-900 ring-1 ring-zinc-700 outline-none ${props.large ? 'h-[88vh] max-w-5xl' : props.wide ? 'max-w-lg' : 'max-w-md'}`}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 px-5 pt-5">
          <h2 id={titleId} className="font-semibold text-zinc-100">
            {props.title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="-mr-2 rounded-lg px-2 py-1 text-sm text-zinc-400 hover:bg-zinc-800 disabled:opacity-50"
          >
            Cerrar
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pt-3 pb-5">
          {props.children}
        </div>
      </div>
    </div>,
    document.body,
  );
}
