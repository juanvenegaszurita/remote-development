import type { DiffSummary } from '@devpod/shared';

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
