import { useCallback, useEffect, useRef, useState } from 'react';
import {
  workflowArtifactSchema,
  workflowRunDtoSchema,
  type WorkflowArtifact,
  type WorkflowRunDto,
} from '@devpod/shared';
import { z } from 'zod';
import { api, ApiError } from '../api.js';
import { notifyWorkflow, onWorkflow } from '../projectEvents.js';

export type WorkflowState =
  | { status: 'loading' }
  | { status: 'ready'; runs: WorkflowRunDto[] }
  | { status: 'error'; message: string };

/** While a phase runs, ask again this often (on the phone the chat socket may be closed). */
export const WORKFLOW_POLL_MS = 3_000;

const message = (error: unknown, fallback: string) =>
  error instanceof ApiError ? error.message : fallback;

/** The project's Spec-Driven features, newest first; follows workflow_updated. */
export function useWorkflows(projectId: string) {
  const [state, setState] = useState<WorkflowState>({ status: 'loading' });
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  /** When each run last changed, to tell the other panels what polling found. */
  const seen = useRef(new Map<string, string>());

  useEffect(() => {
    const controller = new AbortController();
    api(`/api/projects/${encodeURIComponent(projectId)}/workflows`, z.array(workflowRunDtoSchema), {
      signal: controller.signal,
    }).then(
      (runs) => {
        if (controller.signal.aborted) return;
        setState({ status: 'ready', runs });
        for (const run of runs) {
          const before = seen.current.get(run.id);
          seen.current.set(run.id, run.updatedAt);
          if (before !== undefined && before !== run.updatedAt) notifyWorkflow(projectId, run);
        }
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setState({
            status: 'error',
            message: message(error, 'No se pudieron leer las features.'),
          });
        }
      },
    );
    return () => controller.abort();
  }, [projectId, tick]);

  useEffect(
    () =>
      onWorkflow(projectId, (workflow) =>
        setState((current) => {
          if (current.status !== 'ready') return current;
          const known = current.runs.some((r) => r.id === workflow.id);
          return {
            status: 'ready',
            runs: known
              ? current.runs.map((r) => (r.id === workflow.id ? workflow : r))
              : [workflow, ...current.runs],
          };
        }),
      ),
    [projectId],
  );

  const running = state.status === 'ready' && state.runs.some((r) => r.status === 'running');
  useEffect(() => {
    if (!running) return;
    const timer = setTimeout(reload, WORKFLOW_POLL_MS);
    return () => clearTimeout(timer);
  }, [running, state, reload]);

  /** Applies a run the server answered with (start, run, approve, revise). */
  const apply = useCallback((workflow: WorkflowRunDto) => {
    setState((current) =>
      current.status !== 'ready'
        ? { status: 'ready', runs: [workflow] }
        : {
            status: 'ready',
            runs: current.runs.some((r) => r.id === workflow.id)
              ? current.runs.map((r) => (r.id === workflow.id ? workflow : r))
              : [workflow, ...current.runs],
          },
    );
  }, []);

  return { state, reload, apply };
}

export type ArtifactState =
  | { status: 'loading' }
  | { status: 'ready'; artifact: WorkflowArtifact }
  | { status: 'missing'; message: string };

/** The file of a phase; `version` (the run's updatedAt) refetches it after each change. */
export function useArtifact(runId: string, phase: string, version: string): ArtifactState {
  const [state, setState] = useState<ArtifactState>({ status: 'loading' });
  useEffect(() => {
    const controller = new AbortController();
    api(
      `/api/workflows/${encodeURIComponent(runId)}/artifacts/${encodeURIComponent(phase)}`,
      workflowArtifactSchema,
      { signal: controller.signal },
    ).then(
      (artifact) => {
        if (!controller.signal.aborted) setState({ status: 'ready', artifact });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setState({ status: 'missing', message: message(error, 'No se pudo leer el archivo.') });
        }
      },
    );
    return () => controller.abort();
  }, [runId, phase, version]);
  return state;
}

const runUrl = (id: string, action: string) => `/api/workflows/${encodeURIComponent(id)}/${action}`;

export const workflowApi = {
  start: (projectId: string, description: string) =>
    api(`/api/projects/${encodeURIComponent(projectId)}/workflows`, workflowRunDtoSchema, {
      method: 'POST',
      body: { description },
    }),
  run: (id: string, taskId?: string) =>
    api(runUrl(id, 'run'), workflowRunDtoSchema, {
      method: 'POST',
      body: taskId ? { taskId } : {},
    }),
  approve: (id: string, skip = false) =>
    api(runUrl(id, 'approve'), workflowRunDtoSchema, {
      method: 'POST',
      body: skip ? { skip: true } : {},
    }),
  revise: (id: string, comments: string) =>
    api(runUrl(id, 'revise'), workflowRunDtoSchema, { method: 'POST', body: { comments } }),
  remove: (id: string) =>
    api(`/api/workflows/${encodeURIComponent(id)}`, z.unknown(), { method: 'DELETE' }),
};
