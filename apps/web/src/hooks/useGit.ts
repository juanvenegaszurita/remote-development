import { useCallback, useEffect, useState } from 'react';
import {
  gitResultSchema,
  gitStatusSchema,
  type GitOperation,
  type GitResult,
  type GitStatus,
} from '@devpod/shared';
import { api, ApiError } from '../api.js';
import { notifyDiff, onDiff } from '../projectEvents.js';

export type GitState =
  | { status: 'loading' }
  | { status: 'ready'; git: GitStatus }
  | { status: 'error'; message: string };

/**
 * Where the repo stands for the git menu (F42): branch, pending changes, branches. It is read
 * again when the menu changes something and when the changes of the project change.
 */
export function useGitStatus(projectId: string, repo: string) {
  const [state, setState] = useState<GitState>({ status: 'loading' });
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const url = `/api/projects/${encodeURIComponent(projectId)}/git?repo=${encodeURIComponent(repo)}`;
    api(url, gitStatusSchema, { signal: controller.signal }).then(
      (git) => {
        if (!controller.signal.aborted) setState({ status: 'ready', git });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setState({
          status: 'error',
          message: error instanceof ApiError ? error.message : 'No se pudo leer el estado de git.',
        });
      },
    );
    // A turn, a publish or a discard changed the folder: the branch or the pending state may too.
    const stop = onDiff(projectId, () => setTick((n) => n + 1));
    return () => {
      controller.abort();
      stop();
    };
  }, [projectId, repo, tick]);

  const reload = useCallback(() => setTick((n) => n + 1), []);
  return { state, reload };
}

/** One operation of the git menu; every view of the project follows the new diff. */
export async function runGit(projectId: string, operation: GitOperation): Promise<GitResult> {
  const result = await api(`/api/projects/${encodeURIComponent(projectId)}/git`, gitResultSchema, {
    method: 'POST',
    body: operation,
  });
  notifyDiff(projectId, result.diff);
  return result;
}
