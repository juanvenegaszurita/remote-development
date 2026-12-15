import { z } from 'zod';

/**
 * Events the server derives from `claude -p --output-format stream-json` and sends to the PWA.
 * Validated with zod on both sides.
 */

export const sessionInitEventSchema = z.object({
  type: z.literal('session_init'),
  claudeSessionId: z.string(),
  model: z.string(),
  cwd: z.string(),
  claudeCodeVersion: z.string(),
  permissionMode: z.string(),
  sandboxEnabled: z.boolean(),
  /** "none" means the subscription (OAuth token) is used. */
  apiKeySource: z.string(),
  /** The MCP servers of the turn and whether they connected (F12: connectors that failed). */
  mcpServers: z.array(z.object({ name: z.string(), status: z.string() })).optional(),
});

export const textDeltaEventSchema = z.object({
  type: z.literal('text_delta'),
  messageId: z.string(),
  text: z.string(),
});

export const toolUseEventSchema = z.object({
  type: z.literal('tool_use'),
  toolUseId: z.string(),
  name: z.string(),
  input: z.record(z.string(), z.unknown()),
  /** One-line human summary: the command, the file path or the pattern. */
  summary: z.string(),
});

export const toolResultEventSchema = z.object({
  type: z.literal('tool_result'),
  toolUseId: z.string(),
  isError: z.boolean(),
  /** Output text, truncated for the UI. */
  output: z.string(),
  truncated: z.boolean(),
});

export const permissionDeniedEventSchema = z.object({
  type: z.literal('permission_denied'),
  toolUseId: z.string(),
  toolName: z.string(),
  /** What Claude tried, e.g. the Bash command. */
  summary: z.string(),
  message: z.string(),
});

/** Bash could not start its sandbox (bubblewrap): every command fails until the pod is fixed. */
export const sandboxUnavailableEventSchema = z.object({
  type: z.literal('sandbox_unavailable'),
  toolUseId: z.string(),
  detail: z.string(),
});

export const apiRetryEventSchema = z.object({
  type: z.literal('api_retry'),
  attempt: z.number().int(),
  maxRetries: z.number().int(),
  retryDelayMs: z.number().int(),
  errorStatus: z.number().int().nullable(),
  error: z.string(),
});

/** One window of the subscription's quota. */
export const usageWindowSchema = z.object({
  /** 0..1 of the window used. */
  utilization: z.number(),
  /** Epoch seconds; null when not reported. */
  resetsAt: z.number().nullable(),
});
export type UsageWindow = z.infer<typeof usageWindowSchema>;

export const rateLimitEventSchema = z.object({
  type: z.literal('rate_limit'),
  status: z.string(),
  rateLimitType: z.string().nullable(),
  /** Epoch seconds. */
  resetsAt: z.number().nullable(),
  /** 0..1 use of the five-hour window, when reported. */
  utilization: z.number().nullable(),
  /** The subscription's windows, null when not reported. */
  windows: z.object({
    fiveHour: usageWindowSchema.nullable(),
    sevenDay: usageWindowSchema.nullable(),
  }),
});

export const turnResultEventSchema = z.object({
  type: z.literal('turn_result'),
  claudeSessionId: z.string(),
  subtype: z.string(),
  isError: z.boolean(),
  result: z.string(),
  durationMs: z.number().nullable(),
  numTurns: z.number().nullable(),
  /** Estimated list-price cost; with a subscription it is informative only. */
  costUsd: z.number().nullable(),
  usage: z.object({
    inputTokens: z.number(),
    outputTokens: z.number(),
    cacheReadInputTokens: z.number(),
    cacheCreationInputTokens: z.number(),
  }),
  permissionDenials: z.number().int(),
});

export const streamEventSchema = z.discriminatedUnion('type', [
  sessionInitEventSchema,
  textDeltaEventSchema,
  toolUseEventSchema,
  toolResultEventSchema,
  permissionDeniedEventSchema,
  sandboxUnavailableEventSchema,
  apiRetryEventSchema,
  rateLimitEventSchema,
  turnResultEventSchema,
]);
export type StreamEvent = z.infer<typeof streamEventSchema>;
export type StreamEventType = StreamEvent['type'];
