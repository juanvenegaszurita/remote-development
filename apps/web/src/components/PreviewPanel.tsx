import type { ProjectDto } from '@devpod/shared';
import { EmptyState } from './EmptyState.js';
import { Icon } from './Icon.js';

/** Deploy status and link of the project's preview app (phase 2). */
export function PreviewPanel({ project }: { project: ProjectDto }) {
  return (
    <section aria-label="Preview" className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-zinc-800 px-4 py-3 text-sm text-zinc-400">
        <Icon name="branch" className="size-4" />
        <span className="font-mono">{project.previewBranch}</span>
      </div>
      <div className="min-h-0 flex-1">
        <EmptyState icon="globe" title="Sin deploy todavía">
          {project.coolifyAppUuid
            ? 'Cuando publiques, aquí aparecerá el estado del deploy en Coolify y el link.'
            : 'Este proyecto no tiene una app de Coolify asociada.'}
        </EmptyState>
      </div>
    </section>
  );
}
