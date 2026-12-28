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

/** Every draft with its place, to keep them while the page reloads to update (F37). */
export const exportDrafts = (): Array<{
  projectId: string;
  path: string;
  text: string;
  base: string;
}> =>
  [...drafts].map(([key, draft]) => {
    const [projectId = '', path = ''] = key.split('\0');
    return { projectId, path, ...draft };
  });
export const importDrafts = (
  list: Array<{ projectId: string; path: string; text: string; base: string }>,
): void => {
  for (const { projectId, path, ...draft } of list) {
    if (!drafts.has(keyOf(projectId, path))) setDraft(projectId, path, draft);
  }
};
export const resetDrafts = (): void => drafts.clear();

/** Whether something at `path`, or inside it when it is a folder, has unsaved text. */
export const hasDraftsUnder = (projectId: string, path: string): boolean =>
  [...drafts.keys()].some((key) => isUnder(key, projectId, path));
/** Forgets the unsaved text of what is at `path` or inside it (it was moved or deleted). */
export const dropDraftsUnder = (projectId: string, path: string): void => {
  for (const key of [...drafts.keys()]) if (isUnder(key, projectId, path)) drafts.delete(key);
};

function isUnder(key: string, projectId: string, path: string): boolean {
  const [project = '', file = ''] = key.split('\0');
  return project === projectId && (file === path || file.startsWith(`${path}/`));
}
