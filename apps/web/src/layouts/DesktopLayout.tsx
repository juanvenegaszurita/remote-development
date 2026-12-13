import { ArchiveButton } from '../components/ArchiveButton.js';
import { ChangesPanel } from '../components/ChangesPanel.js';
import { DeployChip } from '../components/DeployStatus.js';
import { ChatPanel } from '../components/ChatPanel.js';
import { EmptyState } from '../components/EmptyState.js';
import { Icon } from '../components/Icon.js';
import { NewProjectButton } from '../components/NewProjectButton.js';
import { NewProjectForm } from '../components/NewProjectForm.js';
import { ProjectList, repoLabel } from '../components/ProjectList.js';
import { ProjectStatus } from '../components/ProjectStatus.js';
import { PublishButton } from '../components/PublishButton.js';
import { selectedProject } from './selected.js';
import type { LayoutProps } from './types.js';

/** ≥ 1024 px: projects | chat | changes, with the project's publish bar on top. */
export function DesktopLayout(props: LayoutProps) {
  const project = selectedProject(props.projects, props.route);
  return (
    <div className="grid h-dvh grid-cols-[18rem_minmax(0,1fr)_minmax(26rem,40%)] grid-rows-[3.5rem_minmax(0,1fr)]">
      <div className="flex items-center gap-2 border-r border-b border-zinc-800 px-4">
        <img src="/favicon.svg" alt="" className="size-6" />
        <span className="font-semibold tracking-tight">DevPod</span>
      </div>

      <header className="col-span-2 flex min-w-0 items-center justify-between gap-4 border-b border-zinc-800 px-5">
        {project ? (
          <div className="flex min-w-0 items-baseline gap-3">
            <h1 className="truncate font-semibold">{project.name}</h1>
            <span className="truncate font-mono text-xs text-zinc-500">
              {repoLabel(project.repoUrl)}
            </span>
            <ProjectStatus status={project.status} />
          </div>
        ) : (
          <span className="text-sm text-zinc-500">
            {props.route.name === 'new' ? 'Nuevo proyecto' : 'Ningún proyecto abierto'}
          </span>
        )}
        <div className="flex shrink-0 items-center gap-2">
          {project && (
            <>
              <DeployChip key={project.id} projectId={project.id} />
              <PublishButton key={project.id} project={project} className="text-sm" />
              <ArchiveButton
                key={`a-${project.id}`}
                project={project}
                onArchive={props.archiveProject}
              />
            </>
          )}
          {props.onLogout && (
            <button
              type="button"
              onClick={props.onLogout}
              aria-label="Cerrar sesión"
              title="Cerrar sesión"
              className="grid size-9 place-items-center rounded-lg text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
            >
              <Icon name="logout" className="size-5" />
            </button>
          )}
        </div>
      </header>

      <aside aria-label="Proyectos" className="flex min-h-0 flex-col border-r border-zinc-800">
        <h2 className="px-4 pt-4 pb-1 text-xs font-medium tracking-wide text-zinc-500 uppercase">
          Proyectos
        </h2>
        <nav className="min-h-0 flex-1 overflow-y-auto">
          <ProjectList
            state={props.projects}
            selectedId={project?.id}
            onRetry={props.reloadProjects}
            onSelect={(p) => props.navigate({ name: 'project', projectId: p.id, tab: 'chat' })}
          />
        </nav>
        <div className="border-t border-zinc-800 p-3">
          <NewProjectButton
            className="w-full"
            active={props.route.name === 'new'}
            onClick={() => props.navigate({ name: 'new' })}
          />
        </div>
      </aside>

      <main className="min-h-0 border-r border-zinc-800">
        {props.route.name === 'new' ? (
          <div className="h-full overflow-y-auto">
            <div className="mx-auto max-w-xl px-6 py-8">
              <h2 className="mb-1 text-lg font-semibold">Nuevo proyecto</h2>
              <p className="mb-6 text-sm text-zinc-500">
                Se clona el repo en el pod y se prepara Graphify. Tarda un minuto.
              </p>
              <NewProjectForm
                onCreated={props.onProjectCreated}
                onCancel={() => props.navigate({ name: 'projects' })}
              />
            </div>
          </div>
        ) : project ? (
          <ChatPanel
            key={project.id}
            project={project}
            onRemoveFailed={props.removeFailedProject}
          />
        ) : (
          <EmptyState icon="folder" title="Elige un proyecto">
            Cada proyecto tiene su repo, su conversación y su preview.
          </EmptyState>
        )}
      </main>

      <aside className="min-h-0">
        {project ? (
          <ChangesPanel key={project.id} project={project} layout="split" />
        ) : (
          <EmptyState icon="diff" title="Cambios">
            Los cambios del proyecto abierto aparecen aquí.
          </EmptyState>
        )}
      </aside>
    </div>
  );
}
