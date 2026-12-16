import { useCallback, useState } from 'react';

/** The desktop columns: projects | chat | right panel. */
export type Column = 'projects' | 'chat' | 'panel';
export type SizedColumn = Exclude<Column, 'chat'>;

export interface Columns {
  /** Width in px; null is the default one. The chat takes the rest. */
  width: Record<SizedColumn, number | null>;
  minimized: Record<Column, boolean>;
  /** The others show as minimized, and come back as they were when it is restored. */
  maximized: Exclude<Column, 'projects'> | null;
}

export const DEFAULT_COLUMNS: Columns = {
  width: { projects: null, panel: null },
  minimized: { projects: false, chat: false, panel: false },
  maximized: null,
};

/** Which columns are minimized on screen. `chatNeeded`: a form or a notice is shown there. */
export function minimizedNow(columns: Columns, chatNeeded = false): Columns['minimized'] {
  const { maximized } = columns;
  const now = maximized
    ? { projects: true, chat: maximized !== 'chat', panel: maximized !== 'panel' }
    : columns.minimized;
  return chatNeeded ? { ...now, chat: false } : now;
}

/** Chat and panel are never both minimized: the other one opens. */
export function minimize(columns: Columns, column: Column, chatNeeded = false): Columns {
  const minimized = { ...minimizedNow(columns, chatNeeded), [column]: true };
  if (column === 'chat') minimized.panel = false;
  if (column === 'panel') minimized.chat = false;
  return { ...columns, minimized, maximized: null };
}

export function open(columns: Columns, column: Column, chatNeeded = false): Columns {
  const minimized = { ...minimizedNow(columns, chatNeeded), [column]: false };
  return { ...columns, minimized, maximized: null };
}

export function toggleMaximized(columns: Columns, column: 'chat' | 'panel'): Columns {
  return { ...columns, maximized: columns.maximized === column ? null : column };
}

/** CSS width of a sized column. It never leaves the chat or the panel without room. */
export function cssWidth(column: SizedColumn, px: number | null): string {
  if (column === 'projects') {
    return `clamp(14rem, ${px === null ? '18rem' : `${px}px`}, calc(100% - 46rem))`;
  }
  return px === null
    ? 'minmax(26rem, 40%)'
    : `clamp(24rem, ${px}px, calc(100% - var(--projects) - 20rem))`;
}

const KEY = 'devpod.columns';

/** The saved columns. Anything unexpected falls back to the default. */
export function loadColumns(): Columns {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as {
      width?: Record<string, unknown>;
      minimized?: Record<string, unknown>;
      maximized?: unknown;
    } | null;
    const px = (value: unknown) =>
      typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
    const minimized = {
      projects: saved?.minimized?.projects === true,
      chat: saved?.minimized?.chat === true,
      panel: saved?.minimized?.panel === true,
    };
    if (minimized.chat) minimized.panel = false;
    return {
      width: { projects: px(saved?.width?.projects), panel: px(saved?.width?.panel) },
      minimized,
      maximized:
        saved?.maximized === 'chat' || saved?.maximized === 'panel' ? saved.maximized : null,
    };
  } catch {
    return DEFAULT_COLUMNS;
  }
}

/** The columns of this browser; they survive a reload. */
export function useColumns() {
  const [columns, setColumns] = useState(loadColumns);
  const change = useCallback((next: Columns) => {
    setColumns(next);
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      // Storage full or blocked: the columns still change, only for this visit.
    }
  }, []);
  return [columns, change] as const;
}
