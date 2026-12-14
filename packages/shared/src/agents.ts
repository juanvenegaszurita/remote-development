import { z } from 'zod';

/**
 * Global agents (F10-01): every project's turns get them with `--agents`, so Claude can
 * delegate to them, and orchestrations (F10-02) run each step as one of them (`--agent`).
 */
export const AGENT_NAME = /^[a-z][a-z0-9-]{1,39}$/;
export const agentNameSchema = z
  .string()
  .trim()
  .regex(AGENT_NAME, 'Usa minúsculas, números y guiones (2 a 40), empezando por una letra');

export const AGENT_MODELS = ['inherit', 'sonnet', 'opus', 'haiku'] as const;
export type AgentModel = (typeof AGENT_MODELS)[number];

/** A Claude Code tool name (Read, Grep, Bash, mcp__browser...), without patterns. */
export const agentToolSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z][A-Za-z0-9_]{0,99}$/, 'Nombre de herramienta inválido');

export const MAX_AGENTS = 30;

export const agentInputSchema = z.object({
  name: agentNameSchema,
  description: z
    .string()
    .trim()
    .min(1, 'Explica cuándo usarlo: Claude lo elige por esta descripción')
    .max(500, 'Máximo 500 caracteres'),
  prompt: z
    .string()
    .trim()
    .min(1, 'Escribe las instrucciones del agente')
    .max(20_000, 'Máximo 20.000 caracteres'),
  /** null: every tool the turn has. */
  tools: z.array(agentToolSchema).max(50).nullable().default(null),
  model: z.enum(AGENT_MODELS).default('inherit'),
});
export type AgentInput = z.infer<typeof agentInputSchema>;

/** The name never changes: orchestrations refer to agents by it. */
export const agentUpdateSchema = agentInputSchema.omit({ name: true });
export type AgentUpdate = z.infer<typeof agentUpdateSchema>;

export const agentDtoSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  prompt: z.string(),
  tools: z.array(z.string()).nullable(),
  model: z.enum(AGENT_MODELS),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type AgentDto = z.infer<typeof agentDtoSchema>;
