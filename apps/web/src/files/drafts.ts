/**
 * Text being edited and not saved yet (F26), by project and file. It lives in memory only: it
 * survives changing tab or file inside the app, not closing the page (the page asks first).
 */
export interface Draft {
  text: string;
  /** The version of the file these edits started from. */
  base: string;
}

const drafts = new Map<string, Draft>();

const keyOf = (projectId: string, path: string): string => `${projectId}\0${path}`;

export const getDraft = (projectId: string, path: string): Draft | undefined =>
  drafts.get(keyOf(projectId, path));
export const setDraft = (projectId: string, path: string, draft: Draft): void => {
  drafts.set(keyOf(projectId, path), draft);
};
export const dropDraft = (projectId: string, path: string): void => {
  drafts.delete(keyOf(projectId, path));
};
export const hasDrafts = (): boolean => drafts.size > 0;
export const resetDrafts = (): void => drafts.clear();
