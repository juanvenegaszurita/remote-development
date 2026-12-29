/** The PWA keeps its place in the URL hash, so the back button and reloads work. */
export const PROJECT_TABS = ['chat', 'changes', 'files', 'specs', 'preview'] as const;
export type ProjectTab = (typeof PROJECT_TABS)[number];

export type Route =
  | { name: 'projects' }
  | { name: 'new' }
  /** `file`: the open one in the Archivos tab, #/p/<id>/files/<path> (F14). */
  | { name: 'project'; projectId: string; tab: ProjectTab; file?: string }
  /** #/p/<id>/edit: the project's settings form. */
  | { name: 'edit'; projectId: string }
  /**
   * #/settings and #/settings/<section>: every setting of the app in one place (F40). The
   * addresses of the screens that were separate before (#/github, #/claude...) still work.
   */
  | { name: 'settings'; section?: SettingsSection };

/**
 * The sections of the settings, in the order they are shown (F40). Their groups and texts are in
 * `settings/sections.ts`.
 */
export const SETTINGS_SECTIONS = [
  'account',
  'appearance',
  'github',
  'connectors',
  'claude',
  'cursor',
  'agents',
  'orchestrations',
  'coolify',
  'users',
  'about',
] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

const isSection = (value: string | undefined): value is SettingsSection =>
  (SETTINGS_SECTIONS as readonly string[]).includes(value ?? '');

export const AGENTS_TABS = ['agents', 'orchestrations'] as const;
export type AgentsTab = (typeof AGENTS_TABS)[number];

/** The screens that were on their own before F40 and now are sections of the settings. */
const LEGACY_SECTIONS: Readonly<Record<string, SettingsSection>> = {
  users: 'users',
  connectors: 'connectors',
  github: 'github',
  claude: 'claude',
  coolify: 'coolify',
  cursor: 'cursor',
};

const isTab = (value: string | undefined): value is ProjectTab =>
  (PROJECT_TABS as readonly string[]).includes(value ?? '');

export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (parts[0] === 'new' && parts.length === 1) return { name: 'new' };
  if (parts[0] === 'settings' && parts.length <= 2) {
    return isSection(parts[1]) ? { name: 'settings', section: parts[1] } : { name: 'settings' };
  }
  const legacy = LEGACY_SECTIONS[parts[0] ?? ''];
  if (legacy !== undefined && parts.length === 1) return { name: 'settings', section: legacy };
  if (parts[0] === 'agents') {
    return {
      name: 'settings',
      section: parts[1] === 'orchestrations' ? 'orchestrations' : 'agents',
    };
  }
  if (parts[0] === 'p' && parts[1]) {
    let projectId: string;
    try {
      projectId = decodeURIComponent(parts[1]);
    } catch {
      return { name: 'projects' };
    }
    if (parts[2] === 'edit' && parts.length === 3) return { name: 'edit', projectId };
    if (parts[2] === 'files' && parts[3]) {
      try {
        return { name: 'project', projectId, tab: 'files', file: decodeURIComponent(parts[3]) };
      } catch {
        return { name: 'project', projectId, tab: 'files' };
      }
    }
    return { name: 'project', projectId, tab: isTab(parts[2]) ? parts[2] : 'chat' };
  }
  return { name: 'projects' };
}

export function routeHash(route: Route): string {
  if (route.name === 'projects') return '#/';
  if (route.name === 'new') return '#/new';
  if (route.name === 'settings') {
    return route.section === undefined ? '#/settings' : `#/settings/${route.section}`;
  }
  if (route.name === 'edit') return `#/p/${encodeURIComponent(route.projectId)}/edit`;
  const tab = `#/p/${encodeURIComponent(route.projectId)}/${route.tab}`;
  return route.tab === 'files' && route.file !== undefined
    ? `${tab}/${encodeURIComponent(route.file)}`
    : tab;
}
