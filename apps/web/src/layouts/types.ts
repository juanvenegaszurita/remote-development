import type { ProjectsState } from '../hooks/useProjects.js';
import type { Route } from '../route.js';

export interface LayoutProps {
  projects: ProjectsState;
  reloadProjects: () => void;
  route: Route;
  navigate: (route: Route) => void;
  onLogout: (() => void) | undefined;
}
