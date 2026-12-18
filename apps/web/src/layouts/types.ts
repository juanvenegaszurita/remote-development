import type { AppStatus, CurrentUser, ProjectDto } from '@devpod/shared';
import type { ProjectsState } from '../hooks/useProjects.js';
import type { Route } from '../route.js';

export interface LayoutProps {
  projects: ProjectsState;
  reloadProjects: () => void;
  onProjectCreated: (project: ProjectDto) => void;
  /** After saving the edit form: refresh the list and go back to the project. */
  onProjectUpdated: (project: ProjectDto) => void;
  /** Deletes a project whose creation failed, then opens the new-project form. */
  removeFailedProject: (id: string) => Promise<void>;
  /** Archives a ready project (after the user confirmed), then shows the list. */
  archiveProject: (id: string) => Promise<void>;
  /** Deletes a project for good, after the user typed its name, then shows the list. */
  deleteProject: (id: string, confirm: string) => Promise<void>;
  route: Route;
  navigate: (route: Route) => void;
  onLogout: (() => void) | undefined;
  /** Who is logged in (F11-01). */
  user: CurrentUser;
  /** State of the pod, with the use of the subscription; null until it loads. */
  status: AppStatus | null;
}
