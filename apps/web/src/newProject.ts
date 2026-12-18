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
  /** Empty, as tokenId: the principal's token is reused. */
  token: string;
  /** A saved token (F16); empty: `token`. */
  tokenId: string;
}

/** What the form holds: plain strings, as typed. */
export interface NewProjectValues {
  name: string;
  /** A saved token (F16); empty: `token`. */
  tokenId: string;
  token: string;
  repoUrl: string;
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
  tokenId: '',
  token: '',
  repoUrl: '',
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
  tokenId: '',
};

const FIELDS = new Set<string>(Object.keys(emptyNewProject).filter((key) => key !== 'repos'));
const EXTRA_FIELD = /^repos\.\d+\.(repoUrl|folder|role|token)$/;

/** A server field the form shows next to an input. */
export const isField = (value: string | undefined): value is string =>
  value !== undefined && (FIELDS.has(value) || EXTRA_FIELD.test(value));

/** The saved token, or the pasted one, or neither. */
export const tokenInput = (value: {
  token: string;
  tokenId: string;
}): { tokenId: string } | { token: string } | Record<string, never> =>
  value.tokenId !== ''
    ? { tokenId: value.tokenId }
    : value.token.trim() !== ''
      ? { token: value.token }
      : {};

/** A repo to create because GitHub does not have it (F21), by the field of its link. */
export type CreateChoices = Partial<Record<string, { private: boolean; description: string }>>;

const createFlag = (choice: CreateChoices[string]) =>
  choice === undefined
    ? {}
    : {
        createIfMissing: {
          private: choice.private,
          ...(choice.description.trim() === '' ? {} : { description: choice.description }),
        },
      };

/** Same rules as the server (shared schema); empty optional fields are left out. */
export function validateNewProject(
  values: NewProjectValues,
  create: CreateChoices = {},
): { ok: true; input: CreateProjectInput } | { ok: false; errors: FieldErrors } {
  const repos = values.repos.map((repo, index) => ({
    repoUrl: repo.repoUrl,
    role: repo.role,
    ...createFlag(create[`repos.${index}.repoUrl`]),
    ...(repo.folder.trim() === '' ? {} : { folder: repo.folder }),
    ...tokenInput(repo),
  }));
  const candidate: CreateProjectInput = {
    name: values.name,
    repoUrl: values.repoUrl,
    ...createFlag(create['repoUrl']),
    ...tokenInput(values),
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
