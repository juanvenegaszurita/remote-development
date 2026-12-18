import { z } from 'zod';

export const workflowModeSchema = z.enum(['chat', 'spec']);
export type WorkflowMode = z.infer<typeof workflowModeSchema>;

/** What a repo is for inside a project; only a label for Claude and the PWA. */
export const repoRoleSchema = z.enum(['frontend', 'backend', 'other']);
export type RepoRole = z.infer<typeof repoRoleSchema>;

/** Id of the principal repo (the one at the project folder) in repo lists. */
export const MAIN_REPO_ID = 'main';

export const repoStatusSchema = z.enum(['creating', 'ready', 'error']);
export type RepoStatus = z.infer<typeof repoStatusSchema>;

/** One repo of a project. Never includes its token. */
export const projectRepoDtoSchema = z.object({
  /** MAIN_REPO_ID for the principal. */
  id: z.string(),
  principal: z.boolean(),
  /** Folder inside the project folder: '' for the principal. */
  path: z.string(),
  repoUrl: z.string(),
  role: repoRoleSchema,
  previewBranch: z.string(),
  coolifyAppUuid: z.string().nullable(),
  status: repoStatusSchema,
  statusDetail: z.string().nullable(),
});
export type ProjectRepoDto = z.infer<typeof projectRepoDtoSchema>;

export const projectStatusSchema = z.enum(['creating', 'ready', 'error', 'archived']);
export type ProjectStatus = z.infer<typeof projectStatusSchema>;

/** Only https://github.com/<owner>/<repo>[.git] (no credentials, no other hosts). */
export const githubRepoUrlSchema = z
  .string()
  .trim()
  .regex(
    /^https:\/\/github\.com\/[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}?(\.git)?\/?$/,
    'Debe ser un link HTTPS de GitHub: https://github.com/usuario/repo',
  );

const previewBranchSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9._/-]{1,100}$/, 'Nombre de rama inválido');

export const githubTokenSchema = z
  .string()
  .trim()
  .min(20, 'El token de GitHub parece incompleto')
  .max(255);

/** A token the person saved (F16), instead of pasting one. It wins over `token`. */
const tokenIdSchema = z.string().trim().min(1).max(64);

/** Folder of an extra repo inside the project folder. */
export const repoFolderSchema = z
  .string()
  .trim()
  .regex(
    /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/,
    'La carpeta lleva minúsculas, números y guiones (máximo 40)',
  );

/** Folders an extra repo can never use: they belong to the principal or to the tools. */
export const RESERVED_REPO_FOLDERS: readonly string[] = ['specs', 'graphify-out', 'node_modules'];

/**
 * Create the repo in GitHub when the link points at one that does not exist (F21). It is only
 * sent after the person said yes: without it a missing repo is an error, never a new repo.
 */
export const createIfMissingSchema = z.object({
  /** Private unless the person chose otherwise. */
  private: z.boolean().default(true),
  description: z.string().trim().max(350).optional(),
});
export type CreateIfMissing = z.input<typeof createIfMissingSchema>;

/** An extra repo of the project (F5). Without `token` or `tokenId`, the principal's is reused. */
export const addRepoInputSchema = z.object({
  repoUrl: githubRepoUrlSchema,
  /** Default: the repo name, as a slug. */
  folder: repoFolderSchema.optional(),
  role: z.enum(['frontend', 'backend', 'other']).default('other'),
  token: githubTokenSchema.optional(),
  tokenId: tokenIdSchema.optional(),
  previewBranch: previewBranchSchema.default('preview'),
  coolifyAppUuid: z.string().trim().min(1).max(64).optional(),
  createIfMissing: createIfMissingSchema.optional(),
});
export type AddRepoInput = z.input<typeof addRepoInputSchema>;

/** PATCH /api/projects/:id/repos/:repoId. */
export const updateRepoInputSchema = z
  .object({
    role: z.enum(['frontend', 'backend', 'other']).optional(),
    previewBranch: previewBranchSchema.optional(),
    coolifyAppUuid: z.string().trim().min(1).max(64).nullable().optional(),
  })
  .refine((input) => Object.values(input).some((v) => v !== undefined), 'No hay nada que cambiar');
export type UpdateRepoInput = z.input<typeof updateRepoInputSchema>;

const createProjectFields = z.object({
  name: z.string().trim().min(1, 'Ponle un nombre al proyecto').max(100),
  repoUrl: githubRepoUrlSchema,
  token: githubTokenSchema.optional(),
  tokenId: tokenIdSchema.optional(),
  coolifyAppUuid: z.string().trim().min(1).max(64).optional(),
  previewBranch: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9._/-]{1,100}$/, 'Nombre de rama inválido')
    .default('preview'),
  workflowMode: workflowModeSchema.default('chat'),
  /** Role of the principal repo. */
  repoRole: z.enum(['frontend', 'backend', 'other']).default('other'),
  createIfMissing: createIfMissingSchema.optional(),
  /** Extra repos cloned next to the principal (F5). */
  repos: z.array(addRepoInputSchema).max(5, 'Máximo 5 repos adicionales').default([]),
});
export const createProjectInputSchema = createProjectFields.refine(
  (input) => input.token !== undefined || input.tokenId !== undefined,
  { path: ['token'], message: 'Falta el token de GitHub' },
);
export type CreateProjectInput = z.input<typeof createProjectInputSchema>;

/**
 * PATCH /api/projects/:id: only what changes. A null Coolify UUID unlinks the app. The name
 * is only what the PWA shows: the slug and the folder stay.
 */
export const updateProjectInputSchema = z
  .object({
    name: createProjectFields.shape.name.optional(),
    token: githubTokenSchema.optional(),
    tokenId: tokenIdSchema.optional(),
    coolifyAppUuid: z.string().trim().min(1).max(64).nullable().optional(),
    previewBranch: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9._/-]{1,100}$/, 'Nombre de rama inválido')
      .optional(),
    workflowMode: workflowModeSchema.optional(),
    repoRole: z.enum(['frontend', 'backend', 'other']).optional(),
  })
  .refine((input) => Object.values(input).some((v) => v !== undefined), 'No hay nada que cambiar');
export type UpdateProjectInput = z.input<typeof updateProjectInputSchema>;

/** What the API returns for a project. Never includes the token. */
export const projectDtoSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  repoUrl: z.string(),
  previewBranch: z.string(),
  coolifyAppUuid: z.string().nullable(),
  workflowMode: workflowModeSchema,
  status: projectStatusSchema,
  statusDetail: z.string().nullable(),
  createdAt: z.string(),
  /** The principal first, then the others in the order they were added. */
  repos: z.array(projectRepoDtoSchema),
  /**
   * How the person asking reaches it (F11-02): owner, shared with them, or admin. Only in
   * GET /api/projects; absent elsewhere, the PWA keeps what it had.
   */
  access: z.enum(['owner', 'shared', 'admin']).optional(),
});
export type ProjectDto = z.infer<typeof projectDtoSchema>;

export const apiErrorSchema = z.object({
  error: z.string(),
  /** In Spanish, ready for the UI. */
  message: z.string(),
  /** Form field the error belongs to (e.g. "token"), when there is one. */
  field: z.string().optional(),
});
export type ApiError = z.infer<typeof apiErrorSchema>;
