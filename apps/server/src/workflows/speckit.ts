import { stat } from 'node:fs/promises';
import type { WorkflowPhase } from '@devpod/shared';
import { baseEnv, run } from '../git/exec.js';

/**
 * Spec Kit v1.5.0 (pinned in deploy/Dockerfile). Flags verified with `specify init --help`
 * of that version: --here works in the current folder, --force skips the "folder not empty"
 * confirmation, --non-interactive never prompts. It copies the bundled templates to
 * .specify/ and the skills to .claude/skills/speckit-*; it needs no network and runs no code
 * of the project (external integrations and extension URLs need --trust-* flags, not given).
 */
export const SPECKIT_INIT_ARGS = [
  'init',
  '--here',
  '--force',
  '--non-interactive',
  '--integration',
  'claude',
  '--script',
  'sh',
] as const;

export const SPECKIT_COMMIT = 'chore: set up Spec Kit for Claude Code';

/** Runs `specify` in the project folder. Injected so tests do not need Spec Kit. */
export type SpecKitRunner = (args: readonly string[], cwd: string) => Promise<void>;

export const runSpecKit: SpecKitRunner = async (args, cwd) => {
  // Same minimal environment as git and graphify: no token, key or API key reaches it.
  await run('specify', args, { cwd, env: baseEnv(), timeoutMs: 5 * 60_000 });
};

/** Files Spec Kit leaves that every phase needs: a project without them is set up again. */
const MARKERS = ['.specify/templates/spec-template.md', '.claude/skills/speckit-specify/SKILL.md'];

/** True when the project folder already has Spec Kit. `resolve` is paths.resolveInProject. */
export async function hasSpecKit(
  resolve: (relativePath: string) => Promise<string>,
): Promise<boolean> {
  for (const marker of MARKERS) {
    const info = await stat(await resolve(marker)).catch(() => null);
    if (!info?.isFile()) return false;
  }
  return true;
}

/**
 * Installs Spec Kit in the project folder and checks that the skills are there.
 * The caller commits the result (so the diff starts clean).
 */
export async function installSpecKit(
  dir: string,
  resolve: (relativePath: string) => Promise<string>,
  specify: SpecKitRunner = runSpecKit,
): Promise<void> {
  await specify(SPECKIT_INIT_ARGS, dir);
  if (!(await hasSpecKit(resolve))) {
    throw new Error('specify init did not create .specify/ and .claude/skills/speckit-*');
  }
}

/**
 * The Spec Kit flow of docs/arquitectura.md, with the skill names of v1.5.0. A project can
 * replace it with its own devpod.workflow.json (workflows/config.ts).
 */
export const SPECKIT_PHASES: readonly WorkflowPhase[] = [
  {
    id: 'constitution',
    name: 'Constitución',
    prompt: '/speckit-constitution',
    artifact: '.specify/memory/constitution.md',
    optional: false,
    once: true,
    tasks: null,
  },
  {
    id: 'specify',
    name: 'Especificación',
    prompt: '/speckit-specify {description}',
    artifact: '{feature}/spec.md',
    optional: false,
    once: false,
    tasks: null,
  },
  {
    id: 'clarify',
    name: 'Aclaraciones',
    prompt: '/speckit-clarify',
    artifact: '{feature}/spec.md',
    optional: true,
    once: false,
    tasks: null,
  },
  {
    id: 'plan',
    name: 'Plan',
    prompt: '/speckit-plan',
    artifact: '{feature}/plan.md',
    optional: false,
    once: false,
    tasks: null,
  },
  {
    id: 'tasks',
    name: 'Tareas',
    prompt: '/speckit-tasks',
    artifact: '{feature}/tasks.md',
    optional: false,
    once: false,
    tasks: null,
  },
  {
    id: 'analyze',
    name: 'Análisis',
    prompt: '/speckit-analyze',
    artifact: null,
    optional: true,
    once: false,
    tasks: null,
  },
  {
    id: 'implement',
    name: 'Implementación',
    prompt: '/speckit-implement',
    artifact: '{feature}/tasks.md',
    optional: false,
    once: false,
    tasks: {
      prompt:
        '/speckit-implement Implement only task {task} of tasks.md, mark it as done there and stop. Do not commit: DevPod commits each task.',
      file: '{feature}/tasks.md',
    },
  },
  {
    id: 'converge',
    name: 'Convergencia',
    prompt: '/speckit-converge',
    artifact: '{feature}/tasks.md',
    optional: true,
    once: false,
    tasks: null,
  },
];
