import type { ProjectDto } from '@devpod/shared';
import type { ProjectsState } from '../hooks/useProjects.js';
import { EmptyState } from './EmptyState.js';
import { ProjectStatus } from './ProjectStatus.js';

/** `owner/repo` from the GitHub link, for the second line of each row. */
export const repoLabel = (url: string) =>
  url.replace(/^https:\/\/github\.com\//, '').replace(/(\.git)?\/?$/, '');

export function ProjectList(props: {
  state: ProjectsState;
  selectedId?: string | undefined;
  onSelect: (project: ProjectDto) => void;
  onRetry: () => void;
}) {
  const { state } = props;
  if (state.status === 'loading') {
    return (
      <ul className="space-y-2 p-3" aria-busy="true" aria-label="Cargando proyectos">
        {[0, 1, 2].map((i) => (
          <li key={i} className="h-14 animate-pulse rounded-xl bg-zinc-900" />
        ))}
      </ul>
    );
  }
  if (state.status === 'error') {
    return (
      <EmptyState icon="folder" title="No se pudo cargar">
        <p>{state.message}</p>
        <button
          type="button"
          onClick={props.onRetry}
          className="mt-3 rounded-lg bg-zinc-800 px-3 py-1.5 text-zinc-100 hover:bg-zinc-700"
        >
          Reintentar
        </button>
      </EmptyState>
    );
  }
  if (state.projects.length === 0) {
    return (
      <EmptyState icon="folder" title="Aún no hay proyectos">
        Crea uno con el link de su repo de GitHub.
      </EmptyState>
    );
  }
  return (
    <ul className="space-y-1 p-2">
      {state.projects.map((project) => {
        const selected = project.id === props.selectedId;
        return (
          <li key={project.id}>
            <button
              type="button"
              onClick={() => props.onSelect(project)}
              aria-current={selected ? 'page' : undefined}
              className={`flex w-full min-w-0 flex-col gap-1 rounded-xl px-3 py-2.5 text-left transition-colors ${
                selected
                  ? 'bg-zinc-800 ring-1 ring-zinc-700'
                  : 'hover:bg-zinc-900 active:bg-zinc-900'
              }`}
            >
              <span className="flex w-full items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-medium">{project.name}</span>
                  {project.access === 'shared' && (
                    <span className="shrink-0 rounded-md bg-sky-950/60 px-1.5 py-0.5 text-[11px] text-sky-300 ring-1 ring-sky-900">
                      Compartido
                    </span>
                  )}
                </span>
                <ProjectStatus status={project.status} />
              </span>
              <span className="truncate font-mono text-xs text-zinc-500">
                {repoLabel(project.repoUrl)}
                {project.repos.length > 1 && (
                  <span className="text-zinc-400"> +{project.repos.length - 1}</span>
                )}
              </span>
              {project.status === 'error' && project.statusDetail && (
                <span className="line-clamp-2 text-xs break-words text-red-400/90">
                  {project.statusDetail}
                </span>
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
