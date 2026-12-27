import { useRef } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { AgentsPage } from '../components/AgentsPage.js';
import { ArchiveButton } from '../components/ArchiveButton.js';
import { DeleteProjectButton } from '../components/DeleteProjectButton.js';
import { ChangesPanel } from '../components/ChangesPanel.js';
import { DeployChips } from '../components/DeployStatus.js';
import { ChatPanel } from '../components/ChatPanel.js';
import { EditProjectButton, EditProjectForm } from '../components/EditProjectForm.js';
import { EmptyState } from '../components/EmptyState.js';
import { Icon } from '../components/Icon.js';
import { NewProjectButton } from '../components/NewProjectButton.js';
import { NewProjectForm } from '../components/NewProjectForm.js';
import { NotificationsButton } from '../components/NotificationsButton.js';
import { ProjectList, repoLabel } from '../components/ProjectList.js';
import { ProjectStatus } from '../components/ProjectStatus.js';
import { PublishButton } from '../components/PublishButton.js';
import { canManage, ProjectMembers } from '../components/ProjectMembers.js';
import { FilesPanel, filesRoute } from '../components/FilesPanel.js';
import { PreviewPanel } from '../components/PreviewPanel.js';
import { SpecPanel } from '../components/SpecPanel.js';
import { ClaudeSessionPage } from '../components/ClaudeSessionPage.js';
import { CoolifyPage } from '../components/CoolifyPage.js';
import { CursorPage } from '../components/CursorPage.js';
import { GithubPage } from '../components/GithubPage.js';
import { ConnectorsPage } from '../components/ConnectorsPage.js';
import { UsagePanel } from '../components/UsagePanel.js';
import { UserBadge, UsersOrNothing } from '../components/UsersPage.js';
import type { ProjectDto } from '@devpod/shared';
import type { ProjectTab, Route } from '../route.js';
import { ColumnButtons, ColumnRail, ColumnResizer } from './ColumnControls.js';
import { cssWidth, minimize, minimizedNow, open, toggleMaximized, useColumns } from './columns.js';
import type { Column, SizedColumn } from './columns.js';
import { selectedProject } from './selected.js';
import type { LayoutProps } from './types.js';

/** ≥ 1024 px: projects | chat | changes, with the project's publish bar on top. */
export function DesktopLayout(props: LayoutProps) {
  const project = selectedProject(props.projects, props.route);
  const grid = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useColumns();
  const { name } = props.route;
  const fullPage =
    name === 'agents' ||
    name === 'users' ||
    name === 'connectors' ||
    name === 'github' ||
    name === 'claude' ||
    name === 'coolify' ||
    name === 'cursor';
  // Forms and notices live in the chat's column: it opens for them, whatever was saved.
  const chatNeeded = !fullPage && (name !== 'project' || project?.status !== 'ready');
  const minimized = minimizedNow(columns, chatNeeded);
  const onMinimize = (column: Column) => () => setColumns(minimize(columns, column, chatNeeded));
  const onOpen = (column: Column) => () => setColumns(open(columns, column, chatNeeded));
  const onMaximize = (column: 'chat' | 'panel') => () =>
    setColumns(toggleMaximized(columns, column));
  const resizer = (column: SizedColumn, label: string) => (
    <ColumnResizer
      column={column}
      name={label}
      width={columns.width[column]}
      grid={grid}
      onResize={(px) => setColumns({ ...columns, width: { ...columns.width, [column]: px } })}
    />
  );
  const rest = 'minmax(0, 1fr)';
  const template = [
    'var(--projects)',
    ...(fullPage
      ? [rest, '0px']
      : minimized.chat
        ? ['3rem', rest]
        : [rest, minimized.panel ? '3rem' : 'var(--panel)']),
  ].join(' ');
  const style = {
    '--projects': minimized.projects ? '3rem' : cssWidth('projects', columns.width.projects),
    '--panel': cssWidth('panel', columns.width.panel),
    gridTemplateColumns: template,
  } as CSSProperties;

  return (
    <div ref={grid} style={style} className="grid h-full grid-rows-[3.5rem_minmax(0,1fr)]">
      <div
        className={`flex min-w-0 items-center gap-2 border-r border-b border-zinc-800 ${
          minimized.projects ? 'justify-center' : 'px-4'
        }`}
      >
        <img src="/favicon.svg" alt="" className="size-6" />
        {!minimized.projects && <span className="font-semibold tracking-tight">DevPod</span>}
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
            {props.route.name === 'new'
              ? 'Nuevo proyecto'
              : props.route.name === 'agents'
                ? 'Agentes'
                : props.route.name === 'users'
                  ? 'Personas'
                  : props.route.name === 'connectors'
                    ? 'Conectores'
                    : props.route.name === 'github'
                      ? 'Tokens de GitHub'
                      : props.route.name === 'claude'
                        ? 'Sesión de Claude'
                        : props.route.name === 'coolify'
                          ? 'Coolify'
                          : props.route.name === 'cursor'
                            ? 'Cursor'
                            : 'Ningún proyecto abierto'}
          </span>
        )}
        <div className="flex shrink-0 items-center gap-2">
          {project && (
            <>
              <DeployChips key={project.id} project={project} />
              <PublishButton key={project.id} project={project} className="text-sm" />
              <EditProjectButton
                project={project}
                onClick={() => props.navigate({ name: 'edit', projectId: project.id })}
              />
              <ArchiveButton
                key={`a-${project.id}`}
                project={project}
                onArchive={props.archiveProject}
              />
              <DeleteProjectButton
                key={`d-${project.id}`}
                project={project}
                onDelete={props.deleteProject}
              />
            </>
          )}
          <NotificationsButton className="grid size-9 place-items-center rounded-lg text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100" />
          <UserBadge user={props.user} />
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

      <aside aria-label="Proyectos" className="relative min-h-0 min-w-0 border-r border-zinc-800">
        {minimized.projects ? (
          <ColumnRail label="Proyectos" name="los proyectos" onOpen={onOpen('projects')} />
        ) : (
          resizer('projects', 'los proyectos')
        )}
        <ColumnBody hidden={minimized.projects}>
          <div className="flex items-center justify-between pt-2 pr-2 pl-4">
            <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">Proyectos</h2>
            <ColumnButtons name="los proyectos" onMinimize={onMinimize('projects')} />
          </div>
          <nav className="min-h-0 flex-1 overflow-y-auto">
            <ProjectList
              state={props.projects}
              selectedId={project?.id}
              onRetry={props.reloadProjects}
              onSelect={(p) => props.navigate({ name: 'project', projectId: p.id, tab: 'chat' })}
            />
          </nav>
          <UsagePanel status={props.status} className="border-t border-zinc-800 px-4 py-3" />
          <div className="space-y-2 border-t border-zinc-800 p-3">
            <button
              type="button"
              onClick={() => props.navigate({ name: 'agents', tab: 'agents' })}
              aria-current={props.route.name === 'agents' ? 'page' : undefined}
              className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-sm text-zinc-300 hover:bg-zinc-900 aria-[current=page]:bg-zinc-900 aria-[current=page]:text-zinc-100"
            >
              <Icon name="agent" className="size-4 text-zinc-500" />
              Agentes
            </button>
            <button
              type="button"
              onClick={() => props.navigate({ name: 'connectors' })}
              aria-current={props.route.name === 'connectors' ? 'page' : undefined}
              className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-sm text-zinc-300 hover:bg-zinc-900 aria-[current=page]:bg-zinc-900 aria-[current=page]:text-zinc-100"
            >
              <Icon name="plug" className="size-4 text-zinc-500" />
              Conectores
            </button>
            <button
              type="button"
              onClick={() => props.navigate({ name: 'github' })}
              aria-current={props.route.name === 'github' ? 'page' : undefined}
              className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-sm text-zinc-300 hover:bg-zinc-900 aria-[current=page]:bg-zinc-900 aria-[current=page]:text-zinc-100"
            >
              <Icon name="key" className="size-4 text-zinc-500" />
              Tokens de GitHub
            </button>
            {props.user.role === 'admin' && (
              <button
                type="button"
                onClick={() => props.navigate({ name: 'cursor' })}
                aria-current={props.route.name === 'cursor' ? 'page' : undefined}
                className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-sm text-zinc-300 hover:bg-zinc-900 aria-[current=page]:bg-zinc-900 aria-[current=page]:text-zinc-100"
              >
                <Icon name="agent" className="size-4 text-zinc-500" />
                Cursor
              </button>
            )}
            {props.user.role === 'admin' && (
              <button
                type="button"
                onClick={() => props.navigate({ name: 'coolify' })}
                aria-current={props.route.name === 'coolify' ? 'page' : undefined}
                className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-sm text-zinc-300 hover:bg-zinc-900 aria-[current=page]:bg-zinc-900 aria-[current=page]:text-zinc-100"
              >
                <Icon name="globe" className="size-4 text-zinc-500" />
                Coolify
              </button>
            )}
            {props.user.role === 'admin' && (
              <button
                type="button"
                onClick={() => props.navigate({ name: 'claude' })}
                aria-current={props.route.name === 'claude' ? 'page' : undefined}
                className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-sm text-zinc-300 hover:bg-zinc-900 aria-[current=page]:bg-zinc-900 aria-[current=page]:text-zinc-100"
              >
                <Icon name="agent" className="size-4 text-zinc-500" />
                Sesión de Claude
              </button>
            )}
            {props.user.role === 'admin' && (
              <button
                type="button"
                onClick={() => props.navigate({ name: 'users' })}
                aria-current={props.route.name === 'users' ? 'page' : undefined}
                className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-sm text-zinc-300 hover:bg-zinc-900 aria-[current=page]:bg-zinc-900 aria-[current=page]:text-zinc-100"
              >
                <Icon name="users" className="size-4 text-zinc-500" />
                Personas
              </button>
            )}
            <NewProjectButton
              className="w-full"
              active={props.route.name === 'new'}
              onClick={() => props.navigate({ name: 'new' })}
            />
          </div>
        </ColumnBody>
      </aside>

      {props.route.name === 'agents' ? (
        <main className="col-span-2 min-h-0">
          <AgentsPage
            tab={props.route.tab}
            navigate={props.navigate}
            readOnly={props.user.role !== 'admin'}
          />
        </main>
      ) : props.route.name === 'users' ? (
        <main className="col-span-2 min-h-0">
          <UsersOrNothing user={props.user} />
        </main>
      ) : props.route.name === 'connectors' ? (
        <main className="col-span-2 min-h-0">
          <ConnectorsPage user={props.user} />
        </main>
      ) : props.route.name === 'github' ? (
        <main className="col-span-2 min-h-0">
          <GithubPage />
        </main>
      ) : props.route.name === 'claude' ? (
        <main className="col-span-2 min-h-0">
          <ClaudeSessionPage user={props.user} />
        </main>
      ) : props.route.name === 'coolify' ? (
        <main className="col-span-2 min-h-0">
          <CoolifyPage user={props.user} />
        </main>
      ) : props.route.name === 'cursor' ? (
        <main className="col-span-2 min-h-0">
          <CursorPage user={props.user} />
        </main>
      ) : (
        <>
          <main className="min-h-0 min-w-0 border-r border-zinc-800">
            {minimized.chat && <ColumnRail label="Chat" name="el chat" onOpen={onOpen('chat')} />}
            <ColumnBody hidden={minimized.chat}>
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
              ) : props.route.name === 'edit' && project?.status === 'ready' ? (
                <div className="h-full overflow-y-auto">
                  <div className="mx-auto max-w-xl px-6 py-8">
                    <h2 className="mb-6 text-lg font-semibold">Editar proyecto</h2>
                    <EditProjectForm
                      key={project.id}
                      project={project}
                      onSaved={props.onProjectUpdated}
                      onReposChanged={props.reloadProjects}
                      isAdmin={props.user.role === 'admin'}
                      onCancel={() =>
                        props.navigate({ name: 'project', projectId: project.id, tab: 'chat' })
                      }
                    />
                    {canManage(project) && <ProjectMembers project={project} />}
                  </div>
                </div>
              ) : project ? (
                <ChatPanel
                  key={project.id}
                  project={project}
                  onRemoveFailed={props.removeFailedProject}
                  providers={props.status?.providers}
                  actions={
                    <ColumnButtons
                      name="el chat"
                      maximized={columns.maximized === 'chat'}
                      onMinimize={onMinimize('chat')}
                      onMaximize={onMaximize('chat')}
                    />
                  }
                />
              ) : (
                <EmptyState icon="folder" title="Elige un proyecto">
                  Cada proyecto tiene su repo, su conversación y su preview.
                </EmptyState>
              )}
            </ColumnBody>
          </main>

          <aside aria-label="Panel del proyecto" className="relative min-h-0 min-w-0">
            {minimized.panel ? (
              <ColumnRail label="Panel" name="el panel" onOpen={onOpen('panel')} />
            ) : (
              !minimized.chat && resizer('panel', 'el panel')
            )}
            <ColumnBody hidden={minimized.panel}>
              {project ? (
                <RightColumn
                  key={project.id}
                  project={project}
                  isAdmin={props.user.role === 'admin'}
                  route={props.route}
                  navigate={props.navigate}
                  actions={
                    <ColumnButtons
                      name="el panel"
                      maximized={columns.maximized === 'panel' && !chatNeeded}
                      onMinimize={onMinimize('panel')}
                      {...(!chatNeeded && { onMaximize: onMaximize('panel') })}
                    />
                  }
                />
              ) : (
                <EmptyState icon="diff" title="Cambios">
                  Los cambios del proyecto abierto aparecen aquí.
                </EmptyState>
              )}
            </ColumnBody>
          </aside>
        </>
      )}
    </div>
  );
}

/** Stays mounted while minimized: the chat keeps its connection and the preview its page. */
function ColumnBody({ hidden, children }: { hidden: boolean; children: ReactNode }) {
  return <div className={hidden ? 'hidden' : 'flex h-full min-h-0 flex-col'}>{children}</div>;
}

/** Right column: the diff, the files, the Spec-Driven panel or the preview (its tab lives in the URL). */
function RightColumn({
  project,
  isAdmin,
  route,
  navigate,
  actions,
}: {
  project: ProjectDto;
  isAdmin: boolean;
  route: Route;
  navigate: (route: Route) => void;
  /** Buttons of the column, after the tabs. */
  actions: ReactNode;
}) {
  const tab = route.name === 'project' && route.tab !== 'chat' ? route.tab : 'changes';
  const go = (next: Exclude<ProjectTab, 'chat'>) =>
    navigate(
      next === 'files'
        ? filesRoute(project.id)
        : { name: 'project', projectId: project.id, tab: next },
    );
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between border-b border-zinc-800 pr-2">
        <div
          role="tablist"
          aria-label="Panel derecho"
          className="flex min-w-0 gap-1 self-end pt-2 pl-2"
        >
          {(
            [
              ['changes', 'Cambios'],
              ['files', 'Archivos'],
              ['specs', 'Specs'],
              ['preview', 'Preview'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => go(id)}
              className={`-mb-px border-b-2 px-2.5 py-1.5 text-sm ${
                tab === id
                  ? 'border-emerald-400 text-zinc-100'
                  : 'border-transparent text-zinc-500 hover:text-zinc-300'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        {actions}
      </div>
      <div className="min-h-0 flex-1">
        {tab === 'files' ? (
          <FilesPanel
            project={project}
            file={route.name === 'project' ? route.file : undefined}
            navigate={navigate}
          />
        ) : tab === 'specs' ? (
          <SpecPanel project={project} />
        ) : tab === 'preview' ? (
          <PreviewPanel project={project} isAdmin={isAdmin} />
        ) : (
          <ChangesPanel project={project} layout="split" />
        )}
      </div>
    </div>
  );
}
