import type { DeployStatus, DiffSummary } from '@devpod/shared';

/** The chat socket of a project announces a new diff; the changes panel listens. */
const DIFF = 'devpod:diff';

interface DiffDetail {
  projectId: string;
  diff: DiffSummary;
}

export function notifyDiff(projectId: string, diff: DiffSummary): void {
  window.dispatchEvent(new CustomEvent<DiffDetail>(DIFF, { detail: { projectId, diff } }));
}

export function onDiff(projectId: string, listener: (diff: DiffSummary) => void): () => void {
  const handler = (event: Event) => {
    const { detail } = event as CustomEvent<DiffDetail>;
    if (detail.projectId === projectId) listener(detail.diff);
  };
  window.addEventListener(DIFF, handler);
  return () => window.removeEventListener(DIFF, handler);
}

/** A deploy changed state (from the chat socket), or a publish started one (from Publicar). */
const DEPLOY = 'devpod:deploy';

interface DeployDetail {
  projectId: string;
  /** null: a publish just went out; ask the server again. */
  deploy: DeployStatus | null;
}

export function notifyDeploy(projectId: string, deploy: DeployStatus | null): void {
  window.dispatchEvent(new CustomEvent<DeployDetail>(DEPLOY, { detail: { projectId, deploy } }));
}

export function onDeploy(
  projectId: string,
  listener: (deploy: DeployStatus | null) => void,
): () => void {
  const handler = (event: Event) => {
    const { detail } = event as CustomEvent<DeployDetail>;
    if (detail.projectId === projectId) listener(detail.deploy);
  };
  window.addEventListener(DEPLOY, handler);
  return () => window.removeEventListener(DEPLOY, handler);
}

/** The project list changed elsewhere (a project was archived): reload it. */
const PROJECTS = 'devpod:projects';

export function notifyProjectsChanged(): void {
  window.dispatchEvent(new Event(PROJECTS));
}

export function onProjectsChanged(listener: () => void): () => void {
  window.addEventListener(PROJECTS, listener);
  return () => window.removeEventListener(PROJECTS, listener);
}
