import { z } from 'zod';
import { providerSchema } from './providers.js';

export const sessionStatusSchema = z.enum(['idle', 'running', 'error']);
export type SessionStatus = z.infer<typeof sessionStatusSchema>;

export const sessionDtoSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  title: z.string().nullable(),
  status: sessionStatusSchema,
  /** The AI provider the conversation runs on (F22). */
  provider: providerSchema.default('claude'),
  /**
   * The provider's own session id (Claude's, or Cursor's chat id); null until the first turn
   * finishes. The name is from when Claude was the only one.
   */
  claudeSessionId: z.string().nullable(),
  createdAt: z.string(),
  lastTurnAt: z.string().nullable(),
});
export type SessionDto = z.infer<typeof sessionDtoSchema>;

export const createSessionInputSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  /** Default: Claude. */
  provider: providerSchema.optional(),
});

export const renameSessionInputSchema = z.object({
  title: z.string().trim().min(1, 'Escribe un nombre').max(120, 'Máximo 120 caracteres'),
});

export const turnStatusSchema = z.enum(['completed', 'failed', 'stopped', 'sandbox_unavailable']);
export type TurnStatus = z.infer<typeof turnStatusSchema>;

export const TOOL_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;

export const toolImageSchema = z.object({
  id: z.uuid(),
  mediaType: z.enum(TOOL_IMAGE_TYPES),
});
export type ToolImage = z.infer<typeof toolImageSchema>;

/** What a stored chat message holds, by kind. */
export const messageContentSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), text: z.string() }),
  z.object({
    kind: z.literal('tool'),
    toolUseId: z.string(),
    name: z.string(),
    summary: z.string(),
    input: z.record(z.string(), z.unknown()),
    result: z
      .object({
        isError: z.boolean(),
        output: z.string(),
        truncated: z.boolean(),
        /** Images the tool returned (browser screenshots), served by GET /api/tool-images/:id. */
        images: z.array(toolImageSchema).optional(),
      })
      .nullable(),
  }),
  z.object({
    kind: z.literal('notice'),
    level: z.enum(['info', 'warning', 'error']),
    code: z.string(),
    /** In Spanish, ready for the UI. */
    message: z.string(),
  }),
  z.object({
    kind: z.literal('turn_end'),
    status: turnStatusSchema,
    durationMs: z.number().nullable(),
    numTurns: z.number().nullable(),
    costUsd: z.number().nullable(),
  }),
]);
export type MessageContent = z.infer<typeof messageContentSchema>;

export const messageRoleSchema = z.enum(['user', 'assistant', 'tool', 'system']);

export const messageDtoSchema = z.object({
  id: z.number().int(),
  sessionId: z.string(),
  turnId: z.string().nullable(),
  role: messageRoleSchema,
  content: messageContentSchema,
  createdAt: z.string(),
});
export type MessageDto = z.infer<typeof messageDtoSchema>;
