import { z } from 'zod';
import { claudeTokenSourceSchema } from './claude.js';
import { providerStatusSchema } from './providers.js';
import { usageWindowSchema } from './events.js';

/** Days at or below which the PWA warns that the Claude token is about to expire. */
export const TOKEN_WARNING_DAYS = 30;

/** Use of the Claude subscription, as the last turn reported it. */
export const claudeUsageSchema = z.object({
  /** The 5-hour session. */
  fiveHour: usageWindowSchema.nullable(),
  /** The 7 days. */
  sevenDay: usageWindowSchema.nullable(),
  updatedAt: z.string(),
});
export type ClaudeUsage = z.infer<typeof claudeUsageSchema>;

/** GET /api/status: state of the pod the PWA shows outside any project. */
export const appStatusSchema = z.object({
  claudeToken: z.object({
    /** YYYY-MM-DD from the sign-in in the app or from CLAUDE_TOKEN_EXPIRES_AT; null if unknown. */
    expiresAt: z.string().nullable(),
    /** Whole days until expiresAt (0 = expires today, negative = expired); null if unknown. */
    daysLeft: z.number().int().nullable(),
    /** Where the token comes from; absent in answers from before F19. */
    source: claudeTokenSourceSchema.optional(),
  }),
  /** null until the first turn reports it. */
  claudeUsage: claudeUsageSchema.nullable(),
  /** The AI providers of the pod and whether each can run (F22); absent before F22. */
  providers: z.array(providerStatusSchema).optional(),
});
export type AppStatus = z.infer<typeof appStatusSchema>;
