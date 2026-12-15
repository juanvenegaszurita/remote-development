import type { DeployStatus, DiffSummary, WorkflowRunDto } from '@devpod/shared';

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

/** A turn reported the use of the subscription (from the chat socket): reload the status. */
const USAGE = 'devpod:usage';

export function notifyUsage(): void {
  window.dispatchEvent(new Event(USAGE));
}

export function onUsage(listener: () => void): () => void {
  window.addEventListener(USAGE, listener);
  return () => window.removeEventListener(USAGE, listener);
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

/** A Spec-Driven feature changed (from the chat socket): the Specs panel listens. */
const WORKFLOW = 'devpod:workflow';

interface WorkflowDetail {
  projectId: string;
  workflow: WorkflowRunDto;
}

export function notifyWorkflow(projectId: string, workflow: WorkflowRunDto): void {
  window.dispatchEvent(
    new CustomEvent<WorkflowDetail>(WORKFLOW, { detail: { projectId, workflow } }),
  );
}

export function onWorkflow(
  projectId: string,
  listener: (workflow: WorkflowRunDto) => void,
): () => void {
  const handler = (event: Event) => {
    const { detail } = event as CustomEvent<WorkflowDetail>;
    if (detail.projectId === projectId) listener(detail.workflow);
  };
  window.addEventListener(WORKFLOW, handler);
  return () => window.removeEventListener(WORKFLOW, handler);
}

/**
 * Show this conversation in the project's chat (the one where a feature's phases run).
 * Kept per project so a chat that mounts later (mobile tabs) opens it too.
 */
const OPEN_SESSION = 'devpod:open-session';
const preferred = new Map<string, string>();

export function openSession(projectId: string, sessionId: string): void {
  preferred.set(projectId, sessionId);
  window.dispatchEvent(new CustomEvent(OPEN_SESSION, { detail: { projectId, sessionId } }));
}

/** Forgets the conversations asked for (tests start clean). */
export function resetOpenSessions(): void {
  preferred.clear();
}

export function preferredSession(projectId: string): string | undefined {
  return preferred.get(projectId);
}

export function onOpenSession(projectId: string, listener: (sessionId: string) => void) {
  const handler = (event: Event) => {
    const { detail } = event as CustomEvent<{ projectId: string; sessionId: string }>;
    if (detail.projectId === projectId) listener(detail.sessionId);
  };
  window.addEventListener(OPEN_SESSION, handler);
  return () => window.removeEventListener(OPEN_SESSION, handler);
}

/** The project's conversations changed (one was deleted, renamed or created): reload them. */
const SESSIONS = 'devpod:sessions';

export function notifySessionsChanged(projectId: string): void {
  window.dispatchEvent(new CustomEvent(SESSIONS, { detail: { projectId } }));
}

export function onSessionsChanged(projectId: string, listener: () => void): () => void {
  const handler = (event: Event) => {
    const { detail } = event as CustomEvent<{ projectId: string }>;
    if (detail.projectId === projectId) listener();
  };
  window.addEventListener(SESSIONS, handler);
  return () => window.removeEventListener(SESSIONS, handler);
}
