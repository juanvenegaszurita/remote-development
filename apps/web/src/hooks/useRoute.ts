import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { rememberProject } from './lastProject.js';
import { parseRoute, routeHash, type Route } from '../route.js';

const subscribe = (onChange: () => void) => {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
};

export function useRoute(): [Route, (route: Route) => void] {
  const hash = useSyncExternalStore(
    subscribe,
    () => window.location.hash,
    () => '',
  );
  const navigate = useCallback((route: Route) => {
    window.location.hash = routeHash(route);
  }, []);
  const route = parseRoute(hash);
  const projectId = route.name === 'project' || route.name === 'edit' ? route.projectId : undefined;
  // The settings can lead back to the settings of the project that was open.
  useEffect(() => {
    if (projectId !== undefined) rememberProject(projectId);
  }, [projectId]);
  return [route, navigate];
}
