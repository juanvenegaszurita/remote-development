import { z } from 'zod';

/**
 * Longest context of a project (F39). It is loaded in every message of every conversation, so
 * the longer it is, the more of the quota each turn spends.
 */
export const AI_CONTEXT_MAX = 20_000;

/** GET /api/projects/:id/context */
export const aiContextSchema = z.object({
  /** What the person wrote; '' when there is none. */
  text: z.string(),
  updatedAt: z.string().nullable(),
});
export type AiContext = z.infer<typeof aiContextSchema>;

/** PUT /api/projects/:id/context */
export const aiContextInputSchema = z.object({ text: z.string().max(AI_CONTEXT_MAX) });

/** POST /api/projects/:id/context/proposal: a draft to edit; it is not saved. */
export const aiContextProposalSchema = z.object({ text: z.string() });
export type AiContextProposal = z.infer<typeof aiContextProposalSchema>;
