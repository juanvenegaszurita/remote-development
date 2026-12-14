/** The PWA keeps its place in the URL hash, so the back button and reloads work. */
export const PROJECT_TABS = ['chat', 'changes', 'specs', 'preview'] as const;
export type ProjectTab = (typeof PROJECT_TABS)[number];

export type Route =
  { name: 'projects' } | { name: 'new' } | { name: 'project'; projectId: string; tab: ProjectTab };

const isTab = (value: string | undefined): value is ProjectTab =>
  (PROJECT_TABS as readonly string[]).includes(value ?? '');

export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (parts[0] === 'new' && parts.length === 1) return { name: 'new' };
  if (parts[0] === 'p' && parts[1]) {
    let projectId: string;
    try {
      projectId = decodeURIComponent(parts[1]);
    } catch {
      return { name: 'projects' };
    }
    return { name: 'project', projectId, tab: isTab(parts[2]) ? parts[2] : 'chat' };
  }
  return { name: 'projects' };
}

export function routeHash(route: Route): string {
  if (route.name === 'projects') return '#/';
  if (route.name === 'new') return '#/new';
  return `#/p/${encodeURIComponent(route.projectId)}/${route.tab}`;
}
