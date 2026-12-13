import { EmptyState } from './EmptyState.js';

/** Files changed by the last turns; the diff comes from git in phase 2 (side by side on desktop). */
export function ChangesPanel({ layout }: { layout: 'split' | 'unified' }) {
  return (
    <section aria-label="Cambios" className="flex h-full min-h-0 flex-col">
      <header className="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
        <h2 className="text-sm font-medium">Cambios</h2>
        <span className="text-xs text-zinc-500">
          {layout === 'split' ? 'Lado a lado' : 'Unificado'}
        </span>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <EmptyState icon="diff" title="Sin cambios">
          Aquí verás los archivos que Claude modifique, con su diff.
        </EmptyState>
      </div>
    </section>
  );
}
