import { useCallback, useEffect, useState } from 'react';
import { projectDtoSchema, type ProjectDto } from '@devpod/shared';
import { z } from 'zod';
import { onProjectsChanged } from '../projectEvents.js';
import { api, ApiError } from '../api.js';

export type ProjectsState =
  | { status: 'loading' }
  | { status: 'ready'; projects: ProjectDto[] }
  | { status: 'error'; message: string };

/** While a project is being cloned, the list refreshes on this interval. */
export const CREATING_POLL_MS = 3000;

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

  // A project being created, or an extra repo being cloned (F5): the list follows them.
  const creating =
    state.status === 'ready' &&
    state.projects.some(
      (p) => p.status === 'creating' || p.repos.some((r) => r.status === 'creating'),
    );

  useEffect(() => {
    if (!creating) return;
    const controller = new AbortController();
    const timer = setInterval(() => {
      void fetchProjects(controller.signal).then((next) => {
        // A failed poll keeps the last good list; the next tick tries again.
        if (!controller.signal.aborted && next.status === 'ready') setState(next);
      });
    }, CREATING_POLL_MS);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [creating]);

  const reload = useCallback(() => {
    setState({ status: 'loading' });
    void fetchProjects().then(setState);
  }, []);

  /** Shows a project the API just returned without waiting for the next fetch. */
  const upsert = useCallback((project: ProjectDto) => {
    setState((current) => {
      const list = current.status === 'ready' ? current.projects : [];
      return {
        status: 'ready',
        // A PATCH answers without `access`: keep the one the list had.
        projects: [
          { ...project, access: project.access ?? list.find((p) => p.id === project.id)?.access },
          ...list.filter((p) => p.id !== project.id),
        ],
      };
    });
  }, []);

  // A project archived on another device: its chat socket closes and the list reloads.
  useEffect(
    () =>
      onProjectsChanged(() => {
        void fetchProjects().then((next) => {
          if (next.status === 'ready') setState(next);
        });
      }),
    [],
  );

  /** Deletes a failed project, or archives a ready one, and drops it from the list. */
  const remove = useCallback(async (id: string) => {
    await api(`/api/projects/${encodeURIComponent(id)}`, z.undefined(), { method: 'DELETE' });
    setState((current) =>
      current.status === 'ready'
        ? { status: 'ready', projects: current.projects.filter((p) => p.id !== id) }
        : current,
    );
  }, []);

  /** Deletes a project for good, after the user typed its name. */
  const purge = useCallback(async (id: string, confirm: string) => {
    await api(`/api/projects/${encodeURIComponent(id)}/purge`, z.undefined(), {
      method: 'POST',
      body: JSON.stringify({ confirm }),
    });
    setState((current) =>
      current.status === 'ready'
        ? { status: 'ready', projects: current.projects.filter((p) => p.id !== id) }
        : current,
    );
  }, []);

  return { state, reload, upsert, remove, purge };
}
