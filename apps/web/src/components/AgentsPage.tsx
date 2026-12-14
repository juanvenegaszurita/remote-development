import { AgentsPanel } from './AgentsPanel.js';

/** Global agents, the same on every project (F10). */
export function AgentsPage() {
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl px-4 py-6 lg:px-6 lg:py-8">
        <AgentsPanel />
      </div>
    </div>
  );
}
