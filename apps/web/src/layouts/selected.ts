import type { ProjectDto } from '@devpod/shared';
import type { ProjectsState } from '../hooks/useProjects.js';
import type { Route } from '../route.js';

export function selectedProject(projects: ProjectsState, route: Route): ProjectDto | undefined {
  if ((route.name !== 'project' && route.name !== 'edit') || projects.status !== 'ready') {
    return undefined;
  }
  return projects.projects.find((p) => p.id === route.projectId);
}
