import { useCallback, useEffect, useState } from 'react';
import { projectDtoSchema, type ProjectDto } from '@devpod/shared';
import { z } from 'zod';
import { api, ApiError } from '../api.js';

export type ProjectsState =
  | { status: 'loading' }
  | { status: 'ready'; projects: ProjectDto[] }
  | { status: 'error'; message: string };

async function fetchProjects(signal?: AbortSignal): Promise<ProjectsState> {
  try {
    const projects = await api(
      '/api/projects',
      z.array(projectDtoSchema),
      signal ? { signal } : {},
    );
    return { status: 'ready', projects };
  } catch (error) {
    return {
      status: 'error',
      message:
        error instanceof ApiError ? error.message : 'No se pudo cargar la lista de proyectos.',
    };
  }
}

export function useProjects() {
  const [state, setState] = useState<ProjectsState>({ status: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    void fetchProjects(controller.signal).then((next) => {
      if (!controller.signal.aborted) setState(next);
    });
    return () => controller.abort();
  }, []);

  const reload = useCallback(() => {
    setState({ status: 'loading' });
    void fetchProjects().then(setState);
  }, []);

  return { state, reload };
}
