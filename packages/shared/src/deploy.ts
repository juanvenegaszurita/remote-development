import { z } from 'zod';

/**
 * Deploy of the project's preview app in Coolify, as the PWA shows it.
 * - unconfigured: no Coolify app for the project, or no Coolify API in the server.
 * - none: the app has never been deployed.
 * - building: queued or in progress, or a publish Coolify has not picked up yet.
 * - running / failed: the last deploy ended.
 * - unknown: Coolify could not be asked (the message says why).
 */
export const deployStateSchema = z.enum([
  'unconfigured',
  'none',
  'building',
  'running',
  'failed',
  'unknown',
]);
export type DeployState = z.infer<typeof deployStateSchema>;

export const deployStatusSchema = z.object({
  state: deployStateSchema,
  /** Public URL of the preview app (http or https only). */
  url: z.string().nullable(),
  /** Commit of the deploy shown, if Coolify reports it. */
  commit: z.string().nullable(),
  /** ISO time of the last change of that deploy. */
  updatedAt: z.string().nullable(),
  /** In Spanish, for unconfigured and unknown. */
  message: z.string().nullable(),
  /** Repo whose app this is (F5): MAIN_REPO_ID or absent for the principal. */
  repo: z.string().optional(),
});
export type DeployStatus = z.infer<typeof deployStatusSchema>;
