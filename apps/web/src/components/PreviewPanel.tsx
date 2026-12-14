import type { ProjectDto } from '@devpod/shared';
import { useDeploy } from '../hooks/useDeploy.js';
import { deployStyles } from './DeployStatus.js';
import { EmptyState } from './EmptyState.js';
import { Icon } from './Icon.js';
import { PublishHistory } from './PublishHistory.js';

const hints: Record<string, string> = {
  building: 'Coolify está construyendo la rama de preview.',
  running: 'La preview está en línea.',
  failed: 'El último deploy falló. Revisa el log en Coolify.',
  none: 'Coolify todavía no despliega esta app. Publica para empezar.',
};

function when(iso: string | null): string | null {
  if (iso === null) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? null
    : date.toLocaleString('es', { dateStyle: 'short', timeStyle: 'short' });
}

/** Deploy status and link of the project's preview app. */
export function PreviewPanel({ project }: { project: ProjectDto }) {
  const state = useDeploy(project.id);
  return (
    <section aria-label="Preview" className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-zinc-800 px-4 py-3 text-sm text-zinc-400">
        <Icon name="branch" className="size-4" />
        <span className="font-mono">{project.previewBranch}</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {state.status === 'loading' && (
          <p className="p-6 text-sm text-zinc-500" role="status">
            Consultando a Coolify…
          </p>
        )}
        {state.status === 'error' && (
          <div className="h-64">
            <EmptyState icon="globe" title="No se pudo leer el deploy">
              {state.message}
            </EmptyState>
          </div>
        )}
        {state.status === 'ready' &&
          (state.deploy.state === 'unconfigured' ? (
            <div className="h-64">
              <EmptyState icon="globe" title="Sin app de Coolify">
                {state.deploy.message}
              </EmptyState>
            </div>
          ) : (
            <div className="flex flex-col gap-4 p-4">
              <div className="rounded-xl p-4 ring-1 ring-zinc-800">
                <p className="flex items-center gap-2 font-medium text-zinc-100" role="status">
                  <span
                    className={`size-2 rounded-full ${deployStyles[state.deploy.state].dot}`}
                    aria-hidden="true"
                  />
                  {deployStyles[state.deploy.state].label}
                </p>
                <p className="mt-1 text-sm text-zinc-400">
                  {state.deploy.message ?? hints[state.deploy.state]}
                </p>
                {(state.deploy.commit !== null || state.deploy.updatedAt !== null) && (
                  <p className="mt-2 font-mono text-xs text-zinc-500">
                    {state.deploy.commit !== null && /^[0-9a-f]{7,}$/i.test(state.deploy.commit)
                      ? state.deploy.commit.slice(0, 7)
                      : state.deploy.commit}
                    {state.deploy.commit !== null && state.deploy.updatedAt !== null && ' · '}
                    {when(state.deploy.updatedAt)}
                  </p>
                )}
              </div>
              {state.deploy.url && (
                <a
                  href={state.deploy.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-center gap-2 rounded-xl bg-zinc-100 px-4 py-3 font-medium text-zinc-900 hover:bg-white"
                >
                  <Icon name="external" className="size-4" />
                  Abrir preview
                </a>
              )}
              {state.deploy.url && (
                <p className="text-center font-mono text-xs break-all text-zinc-500">
                  {state.deploy.url}
                </p>
              )}
            </div>
          ))}
        <div className="p-4 pt-0">
          <PublishHistory projectId={project.id} />
        </div>
      </div>
    </section>
  );
}
