import type { CoolifyAdmin } from './coolifyAdmin.js';
import type { RepoStore } from '../projects/repos.js';

export interface PublishDeployerDeps {
  store: Pick<RepoStore, 'get' | 'deployTrigger'>;
  /** The client of the saved connection (it can create and start things), or null. */
  admin: () => CoolifyAdmin | null;
  /** Follows the deploy of `commit` and announces its changes. */
  watch: (projectId: string, commit: string, repo: string) => void;
  onError: (error: unknown, projectId: string) => void;
}

/**
 * After a Publish (F20): an app that Coolify reads with a deploy key has no GitHub webhook, so
 * DevPod tells Coolify to build it and then follows that deploy. Any other app deploys by
 * GitHub's webhook and is only followed.
 */
export function createPublishDeployer(deps: PublishDeployerDeps) {
  return (projectId: string, commit: string, repo: string): void => {
    const appUuid = deps.store.get(projectId, repo)?.coolifyAppUuid;
    const admin = deps.admin();
    if (appUuid && admin && deps.store.deployTrigger(projectId, repo) === 'api') {
      admin.deploy(appUuid).then(
        () => deps.watch(projectId, commit, repo),
        (error: unknown) => deps.onError(error, projectId),
      );
      return;
    }
    deps.watch(projectId, commit, repo);
  };
}
