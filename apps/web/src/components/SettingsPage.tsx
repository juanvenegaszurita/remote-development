import type { CurrentUser } from '@devpod/shared';
import { lastProject } from '../hooks/lastProject.js';
import type { ProjectsState } from '../hooks/useProjects.js';
import type { Route, SettingsSection } from '../route.js';
import { allowedSection, groupedSettings, type SectionInfo } from '../settings/sections.js';
import { AboutSection } from './AboutSection.js';
import { AccountSection } from './AccountSection.js';
import { AppearanceSection } from './AppearanceSection.js';
import { AgentsPage } from './AgentsPage.js';
import { ClaudeSessionPage } from './ClaudeSessionPage.js';
import { ConnectorsPage } from './ConnectorsPage.js';
import { CoolifyPage } from './CoolifyPage.js';
import { CursorPage } from './CursorPage.js';
import { GithubPage } from './GithubPage.js';
import { Icon } from './Icon.js';
import { canManage } from './ProjectMembers.js';
import { UsersOrNothing } from './UsersPage.js';

interface Props {
  section: SettingsSection | undefined;
  /** Two panes (the list and the section) or one at a time. */
  desktop: boolean;
  user: CurrentUser;
  projects: ProjectsState;
  navigate: (route: Route) => void;
  onLogout: (() => void) | undefined;
}

/** The content of one section. */
function Section({
  id,
  ...props
}: Omit<Props, 'section' | 'desktop' | 'projects'> & { id: SettingsSection }) {
  switch (id) {
    case 'account':
      return <AccountSection user={props.user} onLogout={props.onLogout} />;
    case 'appearance':
      return <AppearanceSection />;
    case 'github':
      return <GithubPage />;
    case 'connectors':
      return <ConnectorsPage user={props.user} />;
    case 'claude':
      return <ClaudeSessionPage user={props.user} />;
    case 'cursor':
      return <CursorPage user={props.user} />;
    case 'agents':
    case 'orchestrations':
      return (
        <AgentsPage tab={id} navigate={props.navigate} readOnly={props.user.role !== 'admin'} />
      );
    case 'coolify':
      return <CoolifyPage user={props.user} />;
    case 'users':
      return <UsersOrNothing user={props.user} />;
    case 'about':
      return <AboutSection />;
  }
}

/** The list of sections, by group, and the shortcut to the settings of the project that was open. */
function SectionList({
  active,
  props,
  withHints,
}: {
  active: SectionInfo | undefined;
  props: Props;
  withHints: boolean;
}) {
  const groups = groupedSettings(props.user.role);
  const projectId = lastProject();
  const project =
    props.projects.status === 'ready'
      ? props.projects.projects.find((p) => p.id === projectId)
      : undefined;
  const ownProject =
    project && project.status === 'ready' && canManage(project) ? project : undefined;
  const item =
    'flex w-full items-center gap-3 rounded-xl px-3 text-left hover:bg-zinc-900 aria-[current=page]:bg-zinc-800 aria-[current=page]:text-zinc-100';
  return (
    <nav aria-label="Secciones de la configuración" className="space-y-5">
      {ownProject && (
        <div>
          <h2 className="px-3 pb-1 text-xs font-medium tracking-wide text-zinc-500 uppercase">
            Proyecto
          </h2>
          <button
            type="button"
            onClick={() => props.navigate({ name: 'edit', projectId: ownProject.id })}
            className={`${item} min-h-12 py-2 text-zinc-300`}
          >
            <Icon name="folder" className="size-5 shrink-0 text-zinc-500" />
            <span className="min-w-0">
              <span className="block truncate text-sm">Ajustes de «{ownProject.name}»</span>
              {withHints && (
                <span className="block text-xs text-zinc-500">
                  Repos, contexto para la IA, personas y más
                </span>
              )}
            </span>
          </button>
        </div>
      )}
      {groups.map(({ group, sections }) => (
        <div key={group.id}>
          <h2 className="px-3 pb-1 text-xs font-medium tracking-wide text-zinc-500 uppercase">
            {group.label}
          </h2>
          <ul>
            {sections.map((section) => (
              <li key={section.id}>
                <button
                  type="button"
                  aria-current={active?.id === section.id ? 'page' : undefined}
                  onClick={() => props.navigate({ name: 'settings', section: section.id })}
                  className={`${item} min-h-12 py-2 text-zinc-300`}
                >
                  <Icon name={section.icon} className="size-5 shrink-0 text-zinc-500" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{section.label}</span>
                    {withHints && (
                      <span className="block text-xs text-zinc-500">{section.hint}</span>
                    )}
                  </span>
                  {section.admin && (
                    <span className="shrink-0 rounded bg-zinc-800 px-1.5 py-0.5 text-[0.6875rem] text-zinc-400">
                      Admin
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}

/**
 * Every setting of the app in one place, in one order (F40): the account, the AI, the deploy, the
 * access and the version. On a wide screen the list stays at the side and the section opens
 * beside it; on a phone the list is the first screen and each section opens from it.
 */
export function SettingsPage(props: Props) {
  const requested = allowedSection(props.section, props.user.role);

  if (props.desktop) {
    // A section is always open: the first one when none was asked for.
    const active = requested ?? allowedSection('account', props.user.role);
    return (
      <div className="flex h-full min-h-0">
        <aside className="w-72 shrink-0 overflow-y-auto border-r border-zinc-800 p-3">
          <SectionList active={active} props={props} withHints={false} />
        </aside>
        <div key={active?.id} className="min-h-0 min-w-0 flex-1">
          {active && <Section id={active.id} {...props} />}
        </div>
      </div>
    );
  }

  const back = () => props.navigate(requested ? { name: 'settings' } : { name: 'projects' });
  return (
    <div className="flex h-full flex-col">
      <header className="pt-safe flex items-center gap-1 border-b border-zinc-800 pr-4 pl-1">
        <button
          type="button"
          onClick={back}
          aria-label={requested ? 'Volver a la configuración' : 'Volver a proyectos'}
          className="grid size-11 shrink-0 place-items-center rounded-xl text-zinc-300 active:bg-zinc-900"
        >
          <Icon name="back" />
        </button>
        <h1 className="flex h-14 items-center font-semibold">
          {requested ? requested.label : 'Configuración'}
        </h1>
      </header>
      <main className="pb-safe min-h-0 flex-1">
        {requested ? (
          <div key={requested.id} className="h-full">
            <Section id={requested.id} {...props} />
          </div>
        ) : (
          <div className="h-full overflow-y-auto p-3">
            <SectionList active={undefined} props={props} withHints />
          </div>
        )}
      </main>
    </div>
  );
}
