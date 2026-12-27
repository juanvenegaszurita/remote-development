import { AgentsPage } from '../components/AgentsPage.js';
import { ArchiveButton } from '../components/ArchiveButton.js';
import { DeleteProjectButton } from '../components/DeleteProjectButton.js';
import { ChangesPanel } from '../components/ChangesPanel.js';
import { ChatPanel } from '../components/ChatPanel.js';
import { EditProjectButton, EditProjectForm } from '../components/EditProjectForm.js';
import { EmptyState } from '../components/EmptyState.js';
import { Icon, type IconName } from '../components/Icon.js';
import { NewProjectButton } from '../components/NewProjectButton.js';
import { NewProjectForm } from '../components/NewProjectForm.js';
import { NotificationsButton } from '../components/NotificationsButton.js';
import { ProjectList } from '../components/ProjectList.js';
import { ProjectStatus } from '../components/ProjectStatus.js';
import { FilesPanel, filesRoute } from '../components/FilesPanel.js';
import { PreviewPanel } from '../components/PreviewPanel.js';
import { PublishButton } from '../components/PublishButton.js';
import { canManage, ProjectMembers } from '../components/ProjectMembers.js';
import { SpecPanel } from '../components/SpecPanel.js';
import { UsagePanel } from '../components/UsagePanel.js';
import { UserBadge, UsersOrNothing } from '../components/UsersPage.js';
import { ClaudeSessionPage } from '../components/ClaudeSessionPage.js';
import { CoolifyPage } from '../components/CoolifyPage.js';
import { CursorPage } from '../components/CursorPage.js';
import { GithubPage } from '../components/GithubPage.js';
import { ConnectorsPage } from '../components/ConnectorsPage.js';
import type { ProjectTab } from '../route.js';
import { selectedProject } from './selected.js';
import type { LayoutProps } from './types.js';

const tabs: { id: ProjectTab; label: string; icon: IconName }[] = [
  { id: 'chat', label: 'Chat', icon: 'chat' },
  { id: 'changes', label: 'Cambios', icon: 'diff' },
  { id: 'files', label: 'Archivos', icon: 'folder' },
  { id: 'specs', label: 'Specs', icon: 'spec' },
  { id: 'preview', label: 'Preview', icon: 'globe' },
];

/** < 1024 px: the project list first; inside a project, Chat | Cambios | Archivos | Specs | Preview tabs. */
export function MobileLayout(props: LayoutProps) {
  const { route } = props;
  if (route.name === 'projects') {
    return (
      <div className="flex h-full flex-col">
        <header className="pt-safe flex items-center justify-between border-b border-zinc-800 px-4">
          <div className="flex h-14 min-w-0 items-center gap-2">
            <UserBadge user={props.user} />
            <h1 className="text-lg font-semibold tracking-tight">Proyectos</h1>
          </div>
          <div className="flex items-center">
            <button
              type="button"
              onClick={() => props.navigate({ name: 'agents', tab: 'agents' })}
              aria-label="Agentes"
              className="grid size-11 place-items-center rounded-xl text-zinc-400 active:bg-zinc-900"
            >
              <Icon name="agent" />
            </button>
            <button
              type="button"
              onClick={() => props.navigate({ name: 'connectors' })}
              aria-label="Conectores"
              className="grid size-11 place-items-center rounded-xl text-zinc-400 active:bg-zinc-900"
            >
              <Icon name="plug" />
            </button>
            {props.user.role === 'admin' && (
              <button
                type="button"
                onClick={() => props.navigate({ name: 'cursor' })}
                aria-label="Cursor"
                className="grid size-11 place-items-center rounded-xl text-zinc-400 active:bg-zinc-900"
              >
                <Icon name="edit" />
              </button>
            )}
            {props.user.role === 'admin' && (
              <button
                type="button"
                onClick={() => props.navigate({ name: 'coolify' })}
                aria-label="Coolify"
                className="grid size-11 place-items-center rounded-xl text-zinc-400 active:bg-zinc-900"
              >
                <Icon name="globe" />
              </button>
            )}
            {props.user.role === 'admin' && (
              <button
                type="button"
                onClick={() => props.navigate({ name: 'claude' })}
                aria-label="Sesión de Claude"
                className="grid size-11 place-items-center rounded-xl text-zinc-400 active:bg-zinc-900"
              >
                <Icon name="agent" />
              </button>
            )}
            {props.user.role === 'admin' && (
              <button
                type="button"
                onClick={() => props.navigate({ name: 'users' })}
                aria-label="Personas"
                className="grid size-11 place-items-center rounded-xl text-zinc-400 active:bg-zinc-900"
              >
                <Icon name="users" />
              </button>
            )}
            <NotificationsButton className="grid size-11 place-items-center rounded-xl text-zinc-400 active:bg-zinc-900" />
            {props.onLogout && (
              <button
                type="button"
                onClick={props.onLogout}
                aria-label="Cerrar sesión"
                className="grid size-11 place-items-center rounded-xl text-zinc-400 active:bg-zinc-900"
              >
                <Icon name="logout" />
              </button>
            )}
          </div>
        </header>
        <main className="min-h-0 flex-1 overflow-y-auto">
          <ProjectList
            state={props.projects}
            onRetry={props.reloadProjects}
            onSelect={(p) => props.navigate({ name: 'project', projectId: p.id, tab: 'chat' })}
          />
        </main>
        <div className="pb-safe border-t border-zinc-800 px-4 pt-3">
          <UsagePanel status={props.status} className="mb-4" />
          <div className="mb-3 flex gap-2">
            <NewProjectButton
              className="min-w-0 flex-1 py-3"
              onClick={() => props.navigate({ name: 'new' })}
            />
            <button
              type="button"
              onClick={() => props.navigate({ name: 'github' })}
              className="flex shrink-0 items-center gap-2 rounded-xl px-4 text-sm text-zinc-300 ring-1 ring-zinc-800 active:bg-zinc-900"
            >
              <Icon name="key" className="size-4 text-zinc-500" />
              Tokens
            </button>
          </div>
        </div>
      </div>
    );
  }

  const back = () => props.navigate({ name: 'projects' });

  if (route.name === 'agents') {
    return (
      <div className="flex h-full flex-col">
        <header className="pt-safe flex items-center gap-1 border-b border-zinc-800 pr-4 pl-1">
          <button
            type="button"
            onClick={back}
            aria-label="Volver a proyectos"
            className="grid size-11 shrink-0 place-items-center rounded-xl text-zinc-300 active:bg-zinc-900"
          >
            <Icon name="back" />
          </button>
          <h1 className="flex h-14 items-center font-semibold">Agentes y orquestaciones</h1>
        </header>
        <main className="pb-safe min-h-0 flex-1">
          <AgentsPage
            tab={route.tab}
            navigate={props.navigate}
            readOnly={props.user.role !== 'admin'}
          />
        </main>
      </div>
    );
  }

  if (route.name === 'connectors') {
    return (
      <div className="flex h-full flex-col">
        <header className="pt-safe flex items-center gap-1 border-b border-zinc-800 pr-4 pl-1">
          <button
            type="button"
            onClick={back}
            aria-label="Volver a proyectos"
            className="grid size-11 shrink-0 place-items-center rounded-xl text-zinc-300 active:bg-zinc-900"
          >
            <Icon name="back" />
          </button>
          <h1 className="flex h-14 items-center font-semibold">Conectores</h1>
        </header>
        <main className="pb-safe min-h-0 flex-1">
          <ConnectorsPage user={props.user} />
        </main>
      </div>
    );
  }

  if (route.name === 'github') {
    return (
      <div className="flex h-full flex-col">
        <header className="pt-safe flex items-center gap-1 border-b border-zinc-800 pr-4 pl-1">
          <button
            type="button"
            onClick={back}
            aria-label="Volver a proyectos"
            className="grid size-11 shrink-0 place-items-center rounded-xl text-zinc-300 active:bg-zinc-900"
          >
            <Icon name="back" />
          </button>
          <h1 className="flex h-14 items-center font-semibold">Tokens de GitHub</h1>
        </header>
        <main className="pb-safe min-h-0 flex-1">
          <GithubPage />
        </main>
      </div>
    );
  }

  if (route.name === 'cursor') {
    return (
      <div className="flex h-full flex-col">
        <header className="pt-safe flex items-center gap-1 border-b border-zinc-800 pr-4 pl-1">
          <button
            type="button"
            onClick={back}
            aria-label="Volver a proyectos"
            className="grid size-11 shrink-0 place-items-center rounded-xl text-zinc-300 active:bg-zinc-900"
          >
            <Icon name="back" />
          </button>
          <h1 className="flex h-14 items-center font-semibold">Cursor</h1>
        </header>
        <main className="pb-safe min-h-0 flex-1">
          <CursorPage user={props.user} />
        </main>
      </div>
    );
  }

  if (route.name === 'coolify') {
    return (
      <div className="flex h-full flex-col">
        <header className="pt-safe flex items-center gap-1 border-b border-zinc-800 pr-4 pl-1">
          <button
            type="button"
            onClick={back}
            aria-label="Volver a proyectos"
            className="grid size-11 shrink-0 place-items-center rounded-xl text-zinc-300 active:bg-zinc-900"
          >
            <Icon name="back" />
          </button>
          <h1 className="flex h-14 items-center font-semibold">Coolify</h1>
        </header>
        <main className="pb-safe min-h-0 flex-1">
          <CoolifyPage user={props.user} />
        </main>
      </div>
    );
  }

  if (route.name === 'claude') {
    return (
      <div className="flex h-full flex-col">
        <header className="pt-safe flex items-center gap-1 border-b border-zinc-800 pr-4 pl-1">
          <button
            type="button"
            onClick={back}
            aria-label="Volver a proyectos"
            className="grid size-11 shrink-0 place-items-center rounded-xl text-zinc-300 active:bg-zinc-900"
          >
            <Icon name="back" />
          </button>
          <h1 className="flex h-14 items-center font-semibold">Sesión de Claude</h1>
        </header>
        <main className="pb-safe min-h-0 flex-1">
          <ClaudeSessionPage user={props.user} />
        </main>
      </div>
    );
  }

  if (route.name === 'users') {
    return (
      <div className="flex h-full flex-col">
        <header className="pt-safe flex items-center gap-1 border-b border-zinc-800 pr-4 pl-1">
          <button
            type="button"
            onClick={back}
            aria-label="Volver a proyectos"
            className="grid size-11 shrink-0 place-items-center rounded-xl text-zinc-300 active:bg-zinc-900"
          >
            <Icon name="back" />
          </button>
          <h1 className="flex h-14 items-center font-semibold">Personas</h1>
        </header>
        <main className="pb-safe min-h-0 flex-1">
          <UsersOrNothing user={props.user} />
        </main>
      </div>
    );
  }

  if (route.name === 'new') {
    return (
      <div className="flex h-full flex-col">
        <header className="pt-safe flex items-center gap-1 border-b border-zinc-800 pr-4 pl-1">
          <button
            type="button"
            onClick={back}
            aria-label="Volver a proyectos"
            className="grid size-11 shrink-0 place-items-center rounded-xl text-zinc-300 active:bg-zinc-900"
          >
            <Icon name="back" />
          </button>
          <h1 className="flex h-14 items-center font-semibold">Nuevo proyecto</h1>
        </header>
        <main className="pb-safe min-h-0 flex-1 overflow-y-auto">
          <div className="px-4 pt-4 pb-8">
            <p className="mb-5 text-sm text-zinc-500">
              Se clona el repo en el pod y se prepara Graphify. Tarda un minuto.
            </p>
            <NewProjectForm onCreated={props.onProjectCreated} />
          </div>
        </main>
      </div>
    );
  }

  const project = selectedProject(props.projects, route);

  if (route.name === 'edit') {
    const toProject = () =>
      props.navigate({ name: 'project', projectId: route.projectId, tab: 'chat' });
    return (
      <div className="flex h-full flex-col">
        <header className="pt-safe flex items-center gap-1 border-b border-zinc-800 pr-4 pl-1">
          <button
            type="button"
            onClick={toProject}
            aria-label="Volver al proyecto"
            className="grid size-11 shrink-0 place-items-center rounded-xl text-zinc-300 active:bg-zinc-900"
          >
            <Icon name="back" />
          </button>
          <h1 className="flex h-14 min-w-0 items-center truncate font-semibold">Editar proyecto</h1>
        </header>
        <main className="pb-safe min-h-0 flex-1 overflow-y-auto">
          <div className="px-4 pt-4 pb-8">
            {project?.status === 'ready' ? (
              <>
                <EditProjectForm
                  key={project.id}
                  project={project}
                  onSaved={props.onProjectUpdated}
                  onReposChanged={props.reloadProjects}
                  isAdmin={props.user.role === 'admin'}
                  onCancel={toProject}
                />
                {canManage(project) && <ProjectMembers project={project} />}
              </>
            ) : props.projects.status === 'loading' ? null : (
              <EmptyState icon="folder" title="Este proyecto no se puede editar ahora">
                <button type="button" onClick={toProject} className="mt-2 text-emerald-400">
                  Volver al proyecto
                </button>
              </EmptyState>
            )}
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <header className="pt-safe flex items-center gap-1 border-b border-zinc-800 pr-4 pl-1">
        <button
          type="button"
          onClick={back}
          aria-label="Volver a proyectos"
          className="grid size-11 shrink-0 place-items-center rounded-xl text-zinc-300 active:bg-zinc-900"
        >
          <Icon name="back" />
        </button>
        <div className="flex h-14 min-w-0 flex-1 flex-col justify-center">
          <h1 className="truncate leading-tight font-semibold">
            {project?.name ?? (props.projects.status === 'loading' ? 'Cargando…' : 'Proyecto')}
          </h1>
          {project && <ProjectStatus status={project.status} />}
        </div>
        {project && (
          <EditProjectButton
            project={project}
            onClick={() => props.navigate({ name: 'edit', projectId: project.id })}
            className="grid size-11 shrink-0 place-items-center rounded-xl text-zinc-400 active:bg-zinc-900"
          />
        )}
        {project && (
          <ArchiveButton
            key={project.id}
            project={project}
            onArchive={props.archiveProject}
            className="grid size-11 shrink-0 place-items-center rounded-xl text-zinc-400 active:bg-zinc-900"
          />
        )}
        {project && (
          <DeleteProjectButton
            key={`d-${project.id}`}
            project={project}
            onDelete={props.deleteProject}
            className="-mr-2 grid size-11 shrink-0 place-items-center rounded-xl text-zinc-400 active:bg-zinc-900"
          />
        )}
      </header>

      <main className="min-h-0 flex-1">
        {!project ? (
          props.projects.status === 'loading' ? null : (
            <EmptyState icon="folder" title="No existe ese proyecto">
              <button type="button" onClick={back} className="mt-2 text-emerald-400">
                Ver proyectos
              </button>
            </EmptyState>
          )
        ) : route.tab === 'chat' ? (
          <ChatPanel
            key={project.id}
            project={project}
            onRemoveFailed={props.removeFailedProject}
            providers={props.status?.providers}
          />
        ) : route.tab === 'changes' ? (
          <ChangesPanel
            key={project.id}
            project={project}
            layout="unified"
            onOpenChat={() =>
              props.navigate({ name: 'project', projectId: route.projectId, tab: 'chat' })
            }
          />
        ) : route.tab === 'files' ? (
          <FilesPanel
            key={project.id}
            project={project}
            file={route.file}
            navigate={props.navigate}
          />
        ) : route.tab === 'specs' ? (
          <SpecPanel
            key={project.id}
            project={project}
            onOpenChat={() =>
              props.navigate({ name: 'project', projectId: route.projectId, tab: 'chat' })
            }
          />
        ) : (
          <PreviewPanel key={project.id} project={project} isAdmin={props.user.role === 'admin'} />
        )}
      </main>

      {project && route.tab !== 'chat' && route.tab !== 'files' && (
        <div className="border-t border-zinc-800 p-3">
          <PublishButton key={project.id} project={project} className="w-full py-3" />
        </div>
      )}

      <nav
        aria-label="Secciones del proyecto"
        className="pb-safe border-t border-zinc-800 bg-zinc-950"
      >
        <ul className="grid grid-cols-5">
          {tabs.map((tab) => {
            const active = route.tab === tab.id;
            return (
              <li key={tab.id}>
                <button
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() =>
                    props.navigate(
                      // The tab again, with a file open: back to the tree.
                      tab.id === 'files' && !active
                        ? filesRoute(route.projectId)
                        : { name: 'project', projectId: route.projectId, tab: tab.id },
                    )
                  }
                  className={`flex h-14 w-full flex-col items-center justify-center gap-0.5 text-xs ${
                    active ? 'text-emerald-400' : 'text-zinc-500 active:text-zinc-300'
                  }`}
                >
                  <Icon name={tab.icon} className="size-5" />
                  {tab.label}
                </button>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}
