import { readFile, stat } from 'node:fs/promises';
import { workflowConfigSchema, type WorkflowPhase } from '@devpod/shared';
import { SPECKIT_PHASES } from './speckit.js';

/** The project's own flow, at its root. Without it, Spec Kit's phases. */
export const WORKFLOW_FILE = 'devpod.workflow.json';
const MAX_BYTES = 64 * 1024;

export class WorkflowConfigError extends Error {
  override name = 'WorkflowConfigError';
}

export interface LoadedPhases {
  phases: readonly WorkflowPhase[];
  /** Some phase calls a /speckit-* skill: Spec Kit must be installed before it runs. */
  usesSpecKit: boolean;
}

/**
 * Phases for a new feature. Read when the feature starts (a running feature keeps the
 * phases it started with). The prompts only become messages to Claude: the file cannot
 * make the server run anything.
 */
export async function loadWorkflowPhases(
  resolve: (relativePath: string) => Promise<string>,
): Promise<LoadedPhases> {
  // paths.ts refuses a symlink that leaves the project.
  const path = await resolve(WORKFLOW_FILE);
  const info = await stat(path).catch(() => null);
  if (!info) return { phases: SPECKIT_PHASES, usesSpecKit: true };
  if (!info.isFile()) throw new WorkflowConfigError(`${WORKFLOW_FILE} no es un archivo`);
  if (info.size > MAX_BYTES) throw new WorkflowConfigError(`${WORKFLOW_FILE} pasa de 64 KB`);

  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path, 'utf8'));
  } catch {
    throw new WorkflowConfigError(`${WORKFLOW_FILE} no es JSON válido`);
  }
  const parsed = workflowConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.join('.') ?? '';
    throw new WorkflowConfigError(
      `${WORKFLOW_FILE} no es válido${where ? ` en ${where}` : ''}: ${issue?.message ?? 'formato'}`,
    );
  }
  const phases = parsed.data.phases;
  const usesSpecKit = phases.some(
    (p) => p.prompt.startsWith('/speckit-') || p.tasks?.prompt.startsWith('/speckit-') === true,
  );
  return { phases, usesSpecKit };
}
