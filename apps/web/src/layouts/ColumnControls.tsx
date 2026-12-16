import { useRef, useState } from 'react';
import type { RefObject } from 'react';
import { Icon } from '../components/Icon.js';
import { cssWidth } from './columns.js';
import type { SizedColumn } from './columns.js';

const button =
  'grid size-8 shrink-0 place-items-center rounded-lg text-zinc-500 hover:bg-zinc-900 hover:text-zinc-100';

/** Minimize and, when the column allows it, maximize. `name` as in "el chat". */
export function ColumnButtons({
  name,
  maximized = false,
  onMinimize,
  onMaximize,
}: {
  name: string;
  maximized?: boolean;
  onMinimize: () => void;
  onMaximize?: () => void;
}) {
  const maximizeLabel = maximized ? 'Restaurar columnas' : `Maximizar ${name}`;
  return (
    <div className="flex shrink-0 items-center">
      <button
        type="button"
        onClick={onMinimize}
        aria-label={`Minimizar ${name}`}
        title={`Minimizar ${name}`}
        className={button}
      >
        <Icon name="minimize" className="size-4" />
      </button>
      {onMaximize && (
        <button
          type="button"
          onClick={onMaximize}
          aria-label={maximizeLabel}
          title={maximizeLabel}
          className={button}
        >
          <Icon name={maximized ? 'restore' : 'maximize'} className="size-4" />
        </button>
      )}
    </div>
  );
}

/** A minimized column: a strip that opens it again. */
export function ColumnRail({
  label,
  name,
  onOpen,
}: {
  label: string;
  name: string;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`Mostrar ${name}`}
      title={`Mostrar ${name}`}
      className="flex h-full w-full flex-col items-center gap-3 pt-4 text-zinc-500 hover:bg-zinc-900 hover:text-zinc-100"
    >
      <Icon name="expand" className="size-4" />
      <span className="text-xs font-medium tracking-wide [writing-mode:vertical-rl]">{label}</span>
    </button>
  );
}

const STEP = 24;

/**
 * The edge of a column: drag it, use the arrow keys, or double click for the default width.
 * While dragging only a CSS variable of the grid changes, so the chat does not render again.
 */
export function ColumnResizer({
  column,
  name,
  width,
  grid,
  onResize,
}: {
  column: SizedColumn;
  name: string;
  width: number | null;
  grid: RefObject<HTMLDivElement | null>;
  onResize: (px: number | null) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; width: number; moved: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);
  // The panel grows to the left.
  const direction = column === 'projects' ? 1 : -1;

  const measure = () => ref.current?.parentElement?.getBoundingClientRect().width ?? 0;
  const show = (px: number) =>
    grid.current?.style.setProperty(`--${column}`, cssWidth(column, Math.max(1, Math.round(px))));
  /** Keeps what is on screen: the CSS limits may have stopped it before `px`. */
  const commit = () => {
    const px = Math.round(measure());
    if (px > 0) {
      show(px);
      onResize(px);
    }
  };
  const end = () => {
    const moved = drag.current?.moved;
    drag.current = null;
    setDragging(false);
    if (moved) commit();
  };

  return (
    <div
      ref={ref}
      role="separator"
      aria-orientation="vertical"
      aria-label={`Cambiar el ancho: ${name}`}
      aria-valuenow={width ?? (column === 'projects' ? 288 : 416)}
      aria-valuemin={column === 'projects' ? 224 : 384}
      tabIndex={0}
      title="Arrastra para cambiar el ancho; doble clic para el ancho normal"
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, width: measure(), moved: false };
        setDragging(true);
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (!start) return;
        const delta = event.clientX - start.x;
        if (delta !== 0) start.moved = true;
        if (start.moved) show(start.width + delta * direction);
      }}
      onLostPointerCapture={end}
      onDoubleClick={() => onResize(null)}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        show(measure() + (event.key === 'ArrowRight' ? STEP : -STEP) * direction);
        commit();
      }}
      className={`group absolute inset-y-0 z-10 w-2 cursor-col-resize touch-none outline-none ${
        column === 'projects' ? '-right-1' : '-left-1'
      }`}
    >
      {/* Over everything while dragging: the preview's iframe would take the pointer. */}
      {dragging && <div className="fixed inset-0 z-50 cursor-col-resize" />}
      <div
        className={`mx-auto h-full w-0.5 group-hover:bg-emerald-400/60 group-focus-visible:bg-emerald-400 ${
          dragging ? 'bg-emerald-400' : ''
        }`}
      />
    </div>
  );
}
