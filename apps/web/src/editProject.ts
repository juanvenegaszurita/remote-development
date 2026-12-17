import {
  type ProjectDto,
  type RepoRole,
  updateProjectInputSchema,
  type UpdateProjectInput,
  type WorkflowMode,
} from '@devpod/shared';
import { tokenInput } from './newProject.js';

/** What the edit form holds. The token starts empty: the server never sends it back. */
export interface EditProjectValues {
  name: string;
  token: string;
  /** A saved token (F16) to use from now on; empty: `token`. */
  tokenId: string;
  coolifyAppUuid: string;
  previewBranch: string;
  workflowMode: WorkflowMode;
  repoRole: RepoRole;
}

export type EditProjectField = keyof EditProjectValues;
export type EditFieldErrors = Partial<Record<EditProjectField, string>>;

export const EDIT_FIELDS: readonly EditProjectField[] = [
  'name',
  'token',
  'workflowMode',
  'coolifyAppUuid',
  'previewBranch',
  'repoRole',
];

export const isEditField = (value: string | undefined): value is EditProjectField =>
  (EDIT_FIELDS as readonly string[]).includes(value ?? '');

export function editValuesOf(project: ProjectDto): EditProjectValues {
  return {
    name: project.name,
    token: '',
    tokenId: '',
    coolifyAppUuid: project.coolifyAppUuid ?? '',
    previewBranch: project.previewBranch,
    workflowMode: project.workflowMode,
    repoRole: project.repos[0]?.role ?? 'other',
  };
}

/**
 * Only what changed, checked with the server's schema. An emptied Coolify field unlinks the
 * app (null); an empty token keeps the stored one.
 */
export function projectChanges(
  project: ProjectDto,
  values: EditProjectValues,
):
  | { ok: true; input: UpdateProjectInput }
  | { ok: false; errors: EditFieldErrors }
  | { ok: 'unchanged' } {
  const input: UpdateProjectInput = {};
  if (values.name.trim() !== project.name) input.name = values.name;
  Object.assign(input, tokenInput(values));
  const coolify = values.coolifyAppUuid.trim();
  if (coolify !== (project.coolifyAppUuid ?? '')) {
    input.coolifyAppUuid = coolify === '' ? null : coolify;
  }
  if (values.previewBranch.trim() !== project.previewBranch) {
    input.previewBranch = values.previewBranch;
  }
  if (values.workflowMode !== project.workflowMode) input.workflowMode = values.workflowMode;
  if (values.repoRole !== (project.repos[0]?.role ?? 'other')) input.repoRole = values.repoRole;
  if (Object.keys(input).length === 0) return { ok: 'unchanged' };

  const result = updateProjectInputSchema.safeParse(input);
  if (result.success) return { ok: true, input };
  const errors: EditFieldErrors = {};
  for (const issue of result.error.issues) {
    const field = String(issue.path[0] ?? '');
    if (isEditField(field)) errors[field] ??= issue.message;
  }
  return { ok: false, errors };
}
