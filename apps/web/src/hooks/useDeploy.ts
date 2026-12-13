import { useEffect, useState } from 'react';
import { deployStatusSchema, type DeployStatus } from '@devpod/shared';
import { api, ApiError } from '../api.js';
import { onDeploy } from '../projectEvents.js';

export type DeployViewState =
  | { status: 'loading' }
  | { status: 'ready'; deploy: DeployStatus }
  | { status: 'error'; message: string };

/** While a deploy builds, ask again this often (the chat socket may not be open). */
export const DEPLOY_POLL_MS = 5_000;

/** Deploy status of the project's preview app; follows deploy_status and each publish. */
export function useDeploy(projectId: string): DeployViewState {
  const [state, setState] = useState<DeployViewState>({ status: 'loading' });
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    api(`/api/projects/${encodeURIComponent(projectId)}/deploy`, deployStatusSchema, {
      signal: controller.signal,
    }).then(
      (deploy) => {
        if (!controller.signal.aborted) setState({ status: 'ready', deploy });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setState({
          status: 'error',
          message: error instanceof ApiError ? error.message : 'No se pudo leer el deploy.',
        });
      },
    );
    const stop = onDeploy(projectId, (deploy) => {
      if (deploy) setState({ status: 'ready', deploy });
      else setTick((n) => n + 1);
    });
    return () => {
      controller.abort();
      stop();
    };
  }, [projectId, tick]);

  const building = state.status === 'ready' && state.deploy.state === 'building';
  useEffect(() => {
    if (!building) return;
    const timer = setTimeout(() => setTick((n) => n + 1), DEPLOY_POLL_MS);
    return () => clearTimeout(timer);
  }, [building, state]);

  return state;
}
