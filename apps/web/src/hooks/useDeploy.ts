import { useEffect, useState } from 'react';
import { deployStatusSchema, MAIN_REPO_ID, type DeployStatus } from '@devpod/shared';
import { api, ApiError } from '../api.js';
import { notifyDeploy, onDeploy } from '../projectEvents.js';

export type DeployViewState =
  | { status: 'loading' }
  | { status: 'ready'; deploy: DeployStatus }
  | { status: 'error'; message: string };

/** While a deploy builds, ask again this often (the chat socket may not be open). */
export const DEPLOY_POLL_MS = 5_000;

/**
 * Deploy status of the preview app of the project (or of one of its repos, F5); follows
 * deploy_status and each publish.
 */
export function useDeploy(projectId: string, repo: string = MAIN_REPO_ID): DeployViewState {
  const [state, setState] = useState<DeployViewState>({ status: 'loading' });
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const query = repo === MAIN_REPO_ID ? '' : `?repo=${encodeURIComponent(repo)}`;
    api(`/api/projects/${encodeURIComponent(projectId)}/deploy${query}`, deployStatusSchema, {
      signal: controller.signal,
    }).then(
      (deploy) => {
        if (controller.signal.aborted) return;
        setState((previous) => {
          // Polled to the end of a build (no chat socket open): the other views follow,
          // like the publish history, which then shows the saved result.
          if (
            previous.status === 'ready' &&
            previous.deploy.state === 'building' &&
            deploy.state !== 'building'
          ) {
            queueMicrotask(() => notifyDeploy(projectId, deploy));
          }
          return { status: 'ready', deploy };
        });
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
      if (!deploy) setTick((n) => n + 1);
      // Another repo's app: not this one's news.
      else if ((deploy.repo ?? MAIN_REPO_ID) === repo) setState({ status: 'ready', deploy });
    });
    return () => {
      controller.abort();
      stop();
    };
  }, [projectId, repo, tick]);

  const building = state.status === 'ready' && state.deploy.state === 'building';
  useEffect(() => {
    if (!building) return;
    const timer = setTimeout(() => setTick((n) => n + 1), DEPLOY_POLL_MS);
    return () => clearTimeout(timer);
  }, [building, state]);

  return state;
}
