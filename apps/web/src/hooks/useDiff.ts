import { useCallback, useEffect, useState } from 'react';
import { diffSummarySchema, fileDiffSchema, type DiffSummary, type FileDiff } from '@devpod/shared';
import { api, ApiError } from '../api.js';
import { notifyDiff, onDiff, onWorkflow } from '../projectEvents.js';

export type DiffState =
  | { status: 'loading' }
  | { status: 'ready'; diff: DiffSummary }
  | { status: 'error'; message: string };

const failure = (error: unknown, fallback: string): DiffState => ({
  status: 'error',
  message: error instanceof ApiError ? error.message : fallback,
});

/** What changed in the project since the last publish; follows diff_updated from the chat. */
export function useDiff(projectId: string) {
  const [state, setState] = useState<DiffState>({ status: 'loading' });
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    api(`/api/projects/${encodeURIComponent(projectId)}/diff`, diffSummarySchema, {
      signal: controller.signal,
    }).then(
      (diff) => {
        if (!controller.signal.aborted) setState({ status: 'ready', diff });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setState(failure(error, 'No se pudieron leer los cambios.'));
      },
    );
    const stop = onDiff(projectId, (diff) => setState({ status: 'ready', diff }));
    // A phase or task of a feature ended: its files and commits are new changes (on the
    // phone the chat socket that would send diff_updated may be closed).
    const stopWorkflow = onWorkflow(projectId, (workflow) => {
      if (workflow.status !== 'running') setTick((n) => n + 1);
    });
    return () => {
      controller.abort();
      stop();
      stopWorkflow();
    };
  }, [projectId, tick]);

  const reload = useCallback(() => setTick((n) => n + 1), []);

  /** Discards exactly the reviewed changes (their version); the new, empty diff comes back. */
  const discard = useCallback(
    /** Every repo's changes, or only `repo`'s (then `version` is the repo's). */
    async (version: string, repo?: string) => {
      const diff = await api(
        `/api/projects/${encodeURIComponent(projectId)}/discard`,
        diffSummarySchema,
        { method: 'POST', body: repo === undefined ? { version } : { version, repo } },
      );
      // Every view of this project (top bar, panel) follows.
      notifyDiff(projectId, diff);
    },
    [projectId],
  );

  return { state, reload, discard };
}

export type FileDiffState =
  | { status: 'loading' }
  | { status: 'ready'; file: FileDiff }
  | { status: 'error'; message: string };

/** The patch of one file; `version` changes whenever the summary does. */
export function useFileDiff(projectId: string, path: string, version: string) {
  const [state, setState] = useState<{ key: string; value: FileDiffState } | null>(null);
  const key = `${path}\0${version}`;

  useEffect(() => {
    const controller = new AbortController();
    const url = `/api/projects/${encodeURIComponent(projectId)}/diff/file?path=${encodeURIComponent(path)}`;
    api(url, fileDiffSchema, { signal: controller.signal }).then(
      (file) => {
        if (!controller.signal.aborted) setState({ key, value: { status: 'ready', file } });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setState({ key, value: failure(error, 'No se pudo leer el diff.') as FileDiffState });
        }
      },
    );
    return () => controller.abort();
  }, [projectId, path, key]);

  return state !== null && state.key === key ? state.value : ({ status: 'loading' } as const);
}
