import type { ProjectDto } from '@devpod/shared';
import { useDeploy } from '../hooks/useDeploy.js';
import { deployStyles } from './DeployStatus.js';
import { EmptyState } from './EmptyState.js';
import { DatabaseCard } from './DatabaseCard.js';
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

/** Deploy status and link of the project's preview app; in a workspace, of each repo's. */
export function PreviewPanel({
  project,
  isAdmin = false,
}: {
  project: ProjectDto;
  /** Admins connect the project's database (F32). */
  isAdmin?: boolean;
}) {
  const several = project.repos.length > 1;
  return (
    <section aria-label="Preview" className="flex h-full min-h-0 flex-col">
      {!several && (
        <div className="flex items-center gap-2 border-b border-zinc-800 px-4 py-3 text-sm text-zinc-400">
          <Icon name="branch" className="size-4" />
          <span className="font-mono">{project.previewBranch}</span>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {several ? (
          <div className="flex flex-col gap-4 p-4">
            {project.repos
              .filter((repo) => repo.status === 'ready')
              .map((repo) => (
                <section
                  key={repo.id}
                  aria-label={`Preview de ${repo.path === '' ? 'principal' : `${repo.path}/`}`}
                  className="flex flex-col gap-2"
                >
                  <h3 className="flex items-center gap-2 text-sm text-zinc-400">
                    <Icon name="folder" className="size-4" />
                    <span className="font-mono text-zinc-200">
                      {repo.path === '' ? 'principal' : `${repo.path}/`}
                    </span>
                    <Icon name="branch" className="size-3.5" />
                    <span className="font-mono">{repo.previewBranch}</span>
                  </h3>
                  <DeployCard projectId={project.id} repo={repo.id} compact />
                </section>
              ))}
          </div>
        ) : (
          <DeployCard projectId={project.id} />
        )}
        <div className="flex flex-col gap-4 p-4 pt-0">
          <DatabaseCard projectId={project.id} isAdmin={isAdmin} />
          <PublishHistory projectId={project.id} />
        </div>
      </div>
    </section>
  );
}

/** One app: its state, last deploy and link. */
function DeployCard(props: { projectId: string; repo?: string; compact?: boolean }) {
  const state = useDeploy(props.projectId, props.repo);
  const pad = props.compact ? '' : 'p-4';
  if (state.status === 'loading') {
    return (
      <p className={`${props.compact ? 'py-2' : 'p-6'} text-sm text-zinc-500`} role="status">
        Consultando a Coolify…
      </p>
    );
  }
  if (state.status === 'error') {
    return props.compact ? (
      <p className="rounded-xl p-4 text-sm text-red-300 ring-1 ring-zinc-800">{state.message}</p>
    ) : (
      <div className="h-64">
        <EmptyState icon="globe" title="No se pudo leer el deploy">
          {state.message}
        </EmptyState>
      </div>
    );
  }
  const { deploy } = state;
  if (deploy.state === 'unconfigured') {
    return props.compact ? (
      <p className="rounded-xl p-4 text-sm text-zinc-500 ring-1 ring-zinc-800">{deploy.message}</p>
    ) : (
      <div className="h-64">
        <EmptyState icon="globe" title="Sin app de Coolify">
          {deploy.message}
        </EmptyState>
      </div>
    );
  }
  return (
    <div className={`flex flex-col gap-4 ${pad}`}>
      <div className="rounded-xl p-4 ring-1 ring-zinc-800">
        <p className="flex items-center gap-2 font-medium text-zinc-100" role="status">
          <span
            className={`size-2 rounded-full ${deployStyles[deploy.state].dot}`}
            aria-hidden="true"
          />
          {deployStyles[deploy.state].label}
        </p>
        <p className="mt-1 text-sm text-zinc-400">{deploy.message ?? hints[deploy.state]}</p>
        {(deploy.commit !== null || deploy.updatedAt !== null) && (
          <p className="mt-2 font-mono text-xs text-zinc-500">
            {deploy.commit !== null && /^[0-9a-f]{7,}$/i.test(deploy.commit)
              ? deploy.commit.slice(0, 7)
              : deploy.commit}
            {deploy.commit !== null && deploy.updatedAt !== null && ' · '}
            {when(deploy.updatedAt)}
          </p>
        )}
      </div>
      {deploy.url && (
        <a
          href={deploy.url}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center justify-center gap-2 rounded-xl bg-zinc-100 px-4 py-3 font-medium text-zinc-900 hover:bg-white"
        >
          <Icon name="external" className="size-4" />
          Abrir preview
        </a>
      )}
      {deploy.url && (
        <p className="text-center font-mono text-xs break-all text-zinc-500">{deploy.url}</p>
      )}
    </div>
  );
}
