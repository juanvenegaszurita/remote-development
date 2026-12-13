import {
  createProjectInputSchema,
  type CreateProjectInput,
  type WorkflowMode,
} from '@devpod/shared';

/** What the form holds: plain strings, as typed. */
export interface NewProjectValues {
  name: string;
  repoUrl: string;
  token: string;
  coolifyAppUuid: string;
  previewBranch: string;
  workflowMode: WorkflowMode;
}

export type NewProjectField = keyof NewProjectValues;
export type FieldErrors = Partial<Record<NewProjectField, string>>;

export const emptyNewProject: NewProjectValues = {
  name: '',
  repoUrl: '',
  token: '',
  coolifyAppUuid: '',
  previewBranch: 'preview',
  workflowMode: 'chat',
};

const FIELDS = new Set<string>(Object.keys(emptyNewProject));

export const isField = (value: string | undefined): value is NewProjectField =>
  value !== undefined && FIELDS.has(value);

/** Same rules as the server (shared schema); empty optional fields are left out. */
export function validateNewProject(
  values: NewProjectValues,
): { ok: true; input: CreateProjectInput } | { ok: false; errors: FieldErrors } {
  const candidate: CreateProjectInput = {
    name: values.name,
    repoUrl: values.repoUrl,
    token: values.token,
    workflowMode: values.workflowMode,
    ...(values.coolifyAppUuid.trim() === '' ? {} : { coolifyAppUuid: values.coolifyAppUuid }),
    ...(values.previewBranch.trim() === '' ? {} : { previewBranch: values.previewBranch }),
  };
  const result = createProjectInputSchema.safeParse(candidate);
  if (result.success) return { ok: true, input: candidate };
  const errors: FieldErrors = {};
  for (const issue of result.error.issues) {
    const field = String(issue.path[0] ?? '');
    if (isField(field))
      errors[field] ??= issue.code === 'invalid_type' ? 'Falta este dato' : issue.message;
  }
  return { ok: false, errors };
}
