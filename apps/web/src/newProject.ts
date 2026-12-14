import {
  createProjectInputSchema,
  type CreateProjectInput,
  type RepoRole,
  type WorkflowMode,
} from '@devpod/shared';

/** An extra repo of the new project, as typed (F5). */
export interface ExtraRepoValues {
  repoUrl: string;
  /** Empty: the server names it after the repo. */
  folder: string;
  role: RepoRole;
  /** Empty: the principal's token is reused. */
  token: string;
}

/** What the form holds: plain strings, as typed. */
export interface NewProjectValues {
  name: string;
  repoUrl: string;
  token: string;
  coolifyAppUuid: string;
  previewBranch: string;
  workflowMode: WorkflowMode;
  repoRole: RepoRole;
  repos: ExtraRepoValues[];
}

export type NewProjectField = Exclude<keyof NewProjectValues, 'repos'>;
/** Keyed by field: a top-level one, or a nested one like repos.0.token. */
export type FieldErrors = Partial<Record<string, string>>;

export const emptyNewProject: NewProjectValues = {
  name: '',
  repoUrl: '',
  token: '',
  coolifyAppUuid: '',
  previewBranch: 'preview',
  workflowMode: 'chat',
  repoRole: 'other',
  repos: [],
};

export const emptyExtraRepo: ExtraRepoValues = {
  repoUrl: '',
  folder: '',
  role: 'other',
  token: '',
};

const FIELDS = new Set<string>(Object.keys(emptyNewProject).filter((key) => key !== 'repos'));
const EXTRA_FIELD = /^repos\.\d+\.(repoUrl|folder|role|token)$/;

/** A server field the form shows next to an input. */
export const isField = (value: string | undefined): value is string =>
  value !== undefined && (FIELDS.has(value) || EXTRA_FIELD.test(value));

/** Same rules as the server (shared schema); empty optional fields are left out. */
export function validateNewProject(
  values: NewProjectValues,
): { ok: true; input: CreateProjectInput } | { ok: false; errors: FieldErrors } {
  const repos = values.repos.map((repo) => ({
    repoUrl: repo.repoUrl,
    role: repo.role,
    ...(repo.folder.trim() === '' ? {} : { folder: repo.folder }),
    ...(repo.token.trim() === '' ? {} : { token: repo.token }),
  }));
  const candidate: CreateProjectInput = {
    name: values.name,
    repoUrl: values.repoUrl,
    token: values.token,
    workflowMode: values.workflowMode,
    ...(values.repoRole === 'other' ? {} : { repoRole: values.repoRole }),
    ...(repos.length === 0 ? {} : { repos }),
    ...(values.coolifyAppUuid.trim() === '' ? {} : { coolifyAppUuid: values.coolifyAppUuid }),
    ...(values.previewBranch.trim() === '' ? {} : { previewBranch: values.previewBranch }),
  };
  const result = createProjectInputSchema.safeParse(candidate);
  if (result.success) return { ok: true, input: candidate };
  const errors: FieldErrors = {};
  for (const issue of result.error.issues) {
    const field = issue.path.map(String).join('.');
    if (isField(field)) {
      errors[field] ??= issue.code === 'invalid_type' ? 'Falta este dato' : issue.message;
    }
  }
  return { ok: false, errors };
}
