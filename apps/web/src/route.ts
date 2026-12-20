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
  /** #/agents and #/agents/orchestrations: the global agents and orchestrations (F10). */
  | { name: 'agents'; tab: AgentsTab }
  /** #/users: the people with access, for admins (F11-01). */
  | { name: 'users' }
  /** #/connectors: the person's own MCP connectors (F12). */
  | { name: 'connectors' }
  /** #/github: the person's saved GitHub tokens (F16). */
  | { name: 'github' }
  /** #/claude: sign in with Claude from the app, for admins (F19). */
  | { name: 'claude' }
  /** #/coolify: connect Coolify to create apps from the PWA, for admins (F20). */
  | { name: 'coolify' }
  /** #/cursor: the Cursor API key, the second AI provider, for admins (F22). */
  | { name: 'cursor' };

export const AGENTS_TABS = ['agents', 'orchestrations'] as const;
export type AgentsTab = (typeof AGENTS_TABS)[number];

const isTab = (value: string | undefined): value is ProjectTab =>
  (PROJECT_TABS as readonly string[]).includes(value ?? '');

export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (parts[0] === 'new' && parts.length === 1) return { name: 'new' };
  if (parts[0] === 'users' && parts.length === 1) return { name: 'users' };
  if (parts[0] === 'connectors' && parts.length === 1) return { name: 'connectors' };
  if (parts[0] === 'github' && parts.length === 1) return { name: 'github' };
  if (parts[0] === 'claude' && parts.length === 1) return { name: 'claude' };
  if (parts[0] === 'coolify' && parts.length === 1) return { name: 'coolify' };
  if (parts[0] === 'cursor' && parts.length === 1) return { name: 'cursor' };
  if (parts[0] === 'agents') {
    return { name: 'agents', tab: parts[1] === 'orchestrations' ? 'orchestrations' : 'agents' };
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
  if (route.name === 'users') return '#/users';
  if (route.name === 'connectors') return '#/connectors';
  if (route.name === 'github') return '#/github';
  if (route.name === 'claude') return '#/claude';
  if (route.name === 'coolify') return '#/coolify';
  if (route.name === 'cursor') return '#/cursor';
  if (route.name === 'edit') return `#/p/${encodeURIComponent(route.projectId)}/edit`;
  if (route.name === 'agents')
    return route.tab === 'agents' ? '#/agents' : '#/agents/orchestrations';
  const tab = `#/p/${encodeURIComponent(route.projectId)}/${route.tab}`;
  return route.tab === 'files' && route.file !== undefined
    ? `${tab}/${encodeURIComponent(route.file)}`
    : tab;
}
