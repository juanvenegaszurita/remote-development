import { z } from 'zod';

/** A slash command and its arguments: `/speckit-plan`, `/mi-comando {description}`. */
const promptTemplateSchema = z
  .string()
  .trim()
  .min(2)
  .max(2000)
  .regex(/^\/[A-Za-z0-9][A-Za-z0-9._:-]*(\s[\s\S]*)?$/, 'Debe empezar con un comando: /nombre');

/** One phase of a Spec-Driven flow, as devpod.workflow.json declares it. */
export const workflowPhaseSchema = z.object({
  id: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9-]{0,39}$/),
  name: z.string().trim().min(1).max(60),
  /**
   * What is sent to Claude to run the phase. Placeholders: {description} (the feature as
   * you wrote it) and {task} (the task id, only in task phases).
   */
  prompt: promptTemplateSchema,
  /**
   * File the phase produces, shown for approval. Relative to the project; {feature} is the
   * feature folder Spec Kit created (specs/001-name). Null: the result is in the chat.
   */
  artifact: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[^/\\][^\\]*$/, 'Ruta relativa al proyecto')
    .nullable()
    .default(null),
  /** Can be skipped from the stepper. */
  optional: z.boolean().default(false),
  /** Done once per project (the constitution): later features start after it. */
  once: z.boolean().default(false),
  /** Runs task by task from the tasks file (Implementation), one commit per task. */
  tasks: z
    .object({
      /** Prompt for one task: must include {task}. */
      prompt: promptTemplateSchema.refine((p) => p.includes('{task}'), 'Falta {task}'),
      /** The tasks file, same rules as artifact. */
      file: z.string().trim().min(1).max(200),
    })
    .nullable()
    .default(null),
});
export type WorkflowPhase = z.infer<typeof workflowPhaseSchema>;

export const workflowConfigSchema = z.object({
  phases: z
    .array(workflowPhaseSchema)
    .min(1)
    .max(20)
    .refine((phases) => new Set(phases.map((p) => p.id)).size === phases.length, {
      message: 'Hay fases con el mismo id',
    }),
});
export type WorkflowConfig = z.infer<typeof workflowConfigSchema>;

/**
 * pending: the phase can run. running: Claude is on it. awaiting_approval: it ran, review it.
 * failed: the run failed, run it again or revise. approved: every phase is approved (done).
 */
export const workflowStatusSchema = z.enum([
  'pending',
  'running',
  'awaiting_approval',
  'approved',
  'failed',
]);
export type WorkflowStatus = z.infer<typeof workflowStatusSchema>;

export const workflowTaskSchema = z.object({
  id: z.string(),
  done: z.boolean(),
  text: z.string(),
});
export type WorkflowTask = z.infer<typeof workflowTaskSchema>;

export const workflowRunDtoSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  /** The chat where the phases run (their output is there). */
  sessionId: z.string().nullable(),
  featureName: z.string(),
  description: z.string(),
  /** Feature folder from Spec Kit (specs/001-name), once the specification exists. */
  featureDir: z.string().nullable(),
  /** Git branch of the feature: the folder name. Publish pushes it too. */
  branch: z.string().nullable(),
  phases: z.array(workflowPhaseSchema),
  phase: z.string(),
  status: workflowStatusSchema,
  /** Phases approved or skipped, in order. */
  passed: z.array(z.string()),
  /** Task being run (task phases), or null. */
  currentTask: z.string().nullable(),
  /** Running the remaining tasks one after another. */
  runAll: z.boolean(),
  /** Tasks of the tasks file, in task phases; null elsewhere or before it exists. */
  tasks: z.array(workflowTaskSchema).nullable(),
  /** Why the last run failed, in Spanish. */
  error: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type WorkflowRunDto = z.infer<typeof workflowRunDtoSchema>;

export const startWorkflowInputSchema = z.object({
  description: z.string().trim().min(10, 'Describe la feature en al menos 10 caracteres').max(8000),
});
export const runWorkflowInputSchema = z.object({
  /** In task phases: only this task (T001). Without it: every pending task, one by one. */
  taskId: z
    .string()
    .regex(/^T\d{1,4}$/)
    .optional(),
});
export const approveWorkflowInputSchema = z.object({
  /** Skip an optional phase without running it. */
  skip: z.boolean().optional(),
});
export const reviseWorkflowInputSchema = z.object({
  comments: z.string().trim().min(1, 'Escribe qué cambiar').max(8000),
});

export const workflowArtifactSchema = z.object({
  phase: z.string(),
  path: z.string(),
  content: z.string(),
  truncated: z.boolean(),
});
export type WorkflowArtifact = z.infer<typeof workflowArtifactSchema>;
