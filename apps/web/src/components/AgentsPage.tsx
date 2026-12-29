import type { AgentsTab, Route } from '../route.js';
import { AgentsPanel } from './AgentsPanel.js';
import { OrchestrationsPanel } from './OrchestrationsPanel.js';

/** Global agents and their orchestrations, the same on every project (F10). */
export function AgentsPage({
  tab,
  navigate,
  readOnly = false,
}: {
  tab: AgentsTab;
  navigate: (route: Route) => void;
  /** Members see them; only admins change them (F11-02). */
  readOnly?: boolean;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div
        role="tablist"
        aria-label="Agentes y orquestaciones"
        className="flex gap-1 border-b border-zinc-800 px-3 pt-2 lg:px-5"
      >
        {(
          [
            ['agents', 'Agentes'],
            ['orchestrations', 'Orquestaciones'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => navigate({ name: 'settings', section: id })}
            className={`-mb-px border-b-2 px-3 py-2 text-sm ${
              tab === id
                ? 'border-emerald-400 text-zinc-100'
                : 'border-transparent text-zinc-500 hover:text-zinc-300'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-4 py-6 lg:px-6 lg:py-8">
          {tab === 'agents' ? (
            <AgentsPanel readOnly={readOnly} />
          ) : (
            <OrchestrationsPanel readOnly={readOnly} />
          )}
        </div>
      </div>
    </div>
  );
}
