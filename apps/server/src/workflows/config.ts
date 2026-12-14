import { readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { workflowConfigSchema, type WorkflowPhase } from '@devpod/shared';
import { SPECKIT_PHASES } from './speckit.js';

/** The project's own flow, at its root. Without it, Spec Kit's phases. */
export const WORKFLOW_FILE = 'devpod.workflow.json';
const MAX_BYTES = 64 * 1024;

export class WorkflowConfigError extends Error {
  override name = 'WorkflowConfigError';
}

/** The command a prompt starts with: `/speckit-plan …` → `speckit-plan`. */
export function commandOf(prompt: string): string {
  return /^\/([^\s]+)/.exec(prompt)?.[1] ?? '';
}

/** Spec Kit's skills: installed before the first phase runs, so not there yet when starting. */
const isSpecKit = (name: string) => name.startsWith('speckit-');

/**
 * Slash commands Claude Code finds for this project: `.claude/commands/**.md` (a file in a
 * subfolder answers to its name and to `folder:name`) and `.claude/skills/<name>/SKILL.md`,
 * in the project and in the pod user's ~/.claude. Only names are read, never contents.
 */
export async function availableCommands(
  resolve: (relativePath: string) => Promise<string>,
  home: string = homedir(),
): Promise<Set<string>> {
  const names = new Set<string>();
  const roots = [
    {
      commands: await resolve('.claude/commands').catch(() => null),
      skills: await resolve('.claude/skills').catch(() => null),
    },
    { commands: join(home, '.claude', 'commands'), skills: join(home, '.claude', 'skills') },
  ];
  for (const root of roots) {
    if (root.commands) {
      const entries = await readdir(root.commands, { recursive: true, withFileTypes: true }).catch(
        () => [],
      );
      for (const entry of entries.slice(0, 2000)) {
        if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
        const name = entry.name.slice(0, -'.md'.length);
        names.add(name);
        const folder = relative(root.commands, entry.parentPath);
        if (folder !== '') names.add(`${folder.split(sep).join(':')}:${name}`);
      }
    }
    if (root.skills) {
      const entries = await readdir(root.skills, { withFileTypes: true }).catch(() => []);
      for (const entry of entries.slice(0, 500)) {
        if (!entry.isDirectory()) continue;
        const skill = await stat(join(root.skills, entry.name, 'SKILL.md')).catch(() => null);
        if (skill?.isFile()) names.add(entry.name);
      }
    }
  }
  return names;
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
  // Every command must exist now: a typo would only show up phases later, as a turn that fails.
  const known = await availableCommands(resolve);
  for (const phase of phases) {
    for (const prompt of [phase.prompt, phase.tasks?.prompt]) {
      if (prompt === undefined) continue;
      const name = commandOf(prompt);
      if (!isSpecKit(name) && !known.has(name)) {
        throw new WorkflowConfigError(
          `La fase "${phase.name}" usa /${name}, que no está en .claude/commands/ ni en .claude/skills/ del proyecto`,
        );
      }
    }
  }
  const usesSpecKit = phases.some(
    (p) => p.prompt.startsWith('/speckit-') || p.tasks?.prompt.startsWith('/speckit-') === true,
  );
  return { phases, usesSpecKit };
}
