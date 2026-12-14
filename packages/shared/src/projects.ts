import { z } from 'zod';

export const workflowModeSchema = z.enum(['chat', 'spec']);
export type WorkflowMode = z.infer<typeof workflowModeSchema>;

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

export const createProjectInputSchema = z.object({
  name: z.string().trim().min(1, 'Ponle un nombre al proyecto').max(100),
  repoUrl: githubRepoUrlSchema,
  token: z.string().trim().min(20, 'El token de GitHub parece incompleto').max(255),
  coolifyAppUuid: z.string().trim().min(1).max(64).optional(),
  previewBranch: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9._/-]{1,100}$/, 'Nombre de rama inválido')
    .default('preview'),
  workflowMode: workflowModeSchema.default('chat'),
});
export type CreateProjectInput = z.input<typeof createProjectInputSchema>;

/**
 * PATCH /api/projects/:id: only what changes. A null Coolify UUID unlinks the app. The name
 * is only what the PWA shows: the slug and the folder stay.
 */
export const updateProjectInputSchema = z
  .object({
    name: createProjectInputSchema.shape.name.optional(),
    token: createProjectInputSchema.shape.token.optional(),
    coolifyAppUuid: z.string().trim().min(1).max(64).nullable().optional(),
    previewBranch: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9._/-]{1,100}$/, 'Nombre de rama inválido')
      .optional(),
    workflowMode: workflowModeSchema.optional(),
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
