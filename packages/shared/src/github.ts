import { z } from 'zod';
import { githubTokenSchema } from './projects.js';

/** Most GitHub tokens a person can save. */
export const MAX_GITHUB_TOKENS = 20;

/** POST /api/github/tokens. Without a name, it takes the GitHub user's. */
export const addGithubTokenInputSchema = z.object({
  name: z.string().trim().max(60, 'Máximo 60 caracteres').optional(),
  token: githubTokenSchema,
});
export type AddGithubTokenInput = z.input<typeof addGithubTokenInputSchema>;

/** PATCH /api/github/tokens/:id: the same saved token with a new value (it was renewed). */
export const replaceGithubTokenInputSchema = z.object({ token: githubTokenSchema });

/** A saved token (F16). Never includes its value. */
export const githubTokenDtoSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** GitHub user it belongs to. */
  login: z.string(),
  /** ISO date; null when GitHub does not report one (tokens without expiry). */
  expiresAt: z.string().nullable(),
  createdAt: z.string(),
  /** Names of the projects with a repo that uses it. */
  projects: z.array(z.string()),
});
export type GithubTokenDto = z.infer<typeof githubTokenDtoSchema>;

export const replacedGithubTokenSchema = z.object({
  token: githubTokenDtoSchema,
  /** Repos that could not take the new value (it cannot push there); they keep the old one. */
  failed: z.array(z.object({ project: z.string(), repoUrl: z.string() })),
});
export type ReplacedGithubToken = z.infer<typeof replacedGithubTokenSchema>;

export const githubRepoOptionSchema = z.object({
  /** owner/name */
  fullName: z.string(),
  url: z.string(),
  private: z.boolean(),
  description: z.string().nullable(),
});
export type GithubRepoOption = z.infer<typeof githubRepoOptionSchema>;

/** GET /api/github/tokens/:id/repos: the latest pushed first. */
export const githubRepoListSchema = z.object({
  /** GitHub user of the token: where a new repo goes unless an organization is chosen. */
  login: z.string(),
  repos: z.array(githubRepoOptionSchema),
  /** There are more than the server asked for. */
  truncated: z.boolean(),
});
export type GithubRepoList = z.infer<typeof githubRepoListSchema>;

/** POST /api/github/tokens/:id/repos: a new repo, created with the saved token (F17). */
export const createGithubRepoInputSchema = z.object({
  /** An organization; absent or the token's user: the user's account. */
  owner: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/, 'Cuenta u organización inválida')
    .optional(),
  name: z
    .string()
    .trim()
    .min(1, 'Falta el nombre')
    .max(100, 'Máximo 100 caracteres')
    .regex(
      /^[A-Za-z0-9._-]+$/,
      'Usa solo letras sin tilde, números, puntos, guiones y guiones bajos',
    )
    .refine((name) => name !== '.' && name !== '..', 'Nombre inválido'),
  description: z.string().trim().max(350, 'Máximo 350 caracteres').optional(),
  private: z.boolean().default(true),
});
export type CreateGithubRepoInput = z.input<typeof createGithubRepoInputSchema>;
