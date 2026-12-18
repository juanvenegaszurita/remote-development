import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, stat, writeFile } from 'node:fs/promises';
import type { Database } from 'better-sqlite3';
import {
  MAIN_REPO_ID,
  workflowPhaseSchema,
  type WorkflowArtifact,
  type WorkflowPhase,
  type WorkflowRunDto,
  type WorkflowStatus,
  type WorkflowTask,
} from '@devpod/shared';
import { z } from 'zod';
import type { SessionService } from '../agent/sessions.js';
import type { TurnOutcome } from '../agent/runner.js';
import { openProjectGit } from '../git/project.js';
import { commitPending } from '../git/publish.js';
import type { ProjectPaths } from '../projects/paths.js';
import { createRepoStore } from '../projects/repos.js';
import {
  hasSpecKit,
  installSpecKit,
  runSpecKit,
  SPECKIT_COMMIT,
  type SpecKitRunner,
} from './speckit.js';
import { loadWorkflowPhases, WorkflowConfigError } from './config.js';

export type WorkflowErrorCode =
  | 'project_not_found'
  | 'project_not_ready'
  | 'not_spec_project'
  | 'workflow_not_found'
  | 'workflow_active'
  | 'workflow_running'
  | 'invalid_state'
  | 'phase_not_optional'
  | 'no_artifact'
  | 'artifact_missing'
  | 'task_not_found'
  | 'no_pending_tasks'
  | 'invalid_config';

export class WorkflowError extends Error {
  override name = 'WorkflowError';
  constructor(
    readonly code: WorkflowErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface WorkflowEngine {
  /** Starts a feature with its description and runs its first phase. */
  start(projectId: string, description: string): Promise<WorkflowRunDto>;
  get(id: string): Promise<WorkflowRunDto | undefined>;
  listForProject(projectId: string): Promise<WorkflowRunDto[]>;
  /** Runs the current phase; in a task phase, one task (taskId) or all pending ones. */
  run(id: string, options?: { taskId?: string | undefined }): Promise<WorkflowRunDto>;
  /** Approves the phase (or skips an optional one) and starts the next one. */
  approve(id: string, options?: { skip?: boolean | undefined }): Promise<WorkflowRunDto>;
  /** Runs the phase again with your comments on its result. */
  revise(id: string, comments: string): Promise<WorkflowRunDto>;
  /** The file of the current (or a passed) phase. */
  artifact(id: string, phaseId?: string): Promise<WorkflowArtifact>;
  /** Drops a feature that is not running. Its files and commits stay. */
  remove(id: string): void;
}

export interface WorkflowEngineDeps {
  db: Database;
  paths: ProjectPaths;
  sessions: Pick<SessionService, 'create' | 'send'>;
  author: { name: string; email: string };
  /**
   * Phases for a new feature of this project (devpod.workflow.json or Spec Kit's).
   * `usesSpecKit` says whether Spec Kit must be installed first.
   */
  phases?: (
    resolve: (relativePath: string) => Promise<string>,
  ) => Promise<{ phases: readonly WorkflowPhase[]; usesSpecKit: boolean }>;
  specify?: SpecKitRunner;
  /** Every change of a feature, for the open chats of the project. */
  onUpdate?: (projectId: string, run: WorkflowRunDto) => void;
  onError?: (error: unknown, context: string) => void;
}

/** Largest artifact returned to the PWA. */
const MAX_ARTIFACT_BYTES = 512 * 1024;

interface RunRow {
  id: string;
  project_id: string;
  session_id: string | null;
  feature_name: string;
  description: string;
  branch: string | null;
  feature_dir: string | null;
  phase: string;
  status: WorkflowStatus;
  artifacts: string;
  current_task: string | null;
  run_all: number;
  error: string | null;
  created_at: string;
  updated_at: string;
}

interface ProjectRow {
  slug: string;
  status: string;
  workflow_mode: string;
}

/** What the artifacts column keeps. */
const runStateSchema = z.object({
  passed: z.array(z.string()).default([]),
  phases: z.array(workflowPhaseSchema).default([]),
  usesSpecKit: z.boolean().default(false),
});
type RunState = z.infer<typeof runStateSchema>;

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;
const TASK_LINE = /^\s*[-*]\s*\[([ xX])\]\s*(T\d{1,4})\b[:.\s-]*(.*)$/;

/** Tasks of a Spec Kit tasks.md: `- [ ] T001 [P] [US1] Do something in src/x.ts`. */
export function parseTasks(markdown: string): WorkflowTask[] {
  const tasks: WorkflowTask[] = [];
  const seen = new Set<string>();
  for (const line of markdown.split('\n')) {
    const match = TASK_LINE.exec(line);
    if (!match) continue;
    const [, mark = ' ', id = '', text = ''] = match;
    if (seen.has(id)) continue;
    seen.add(id);
    tasks.push({ id, done: mark !== ' ', text: text.trim().slice(0, 300) });
  }
  return tasks;
}

/** A first line of the description, as the feature's name. */
export function featureNameOf(description: string): string {
  const line = description.trim().split('\n')[0]?.trim() ?? '';
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

const FEATURE_DIR = /^specs\/[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;

export function createWorkflowEngine(deps: WorkflowEngineDeps): WorkflowEngine {
  const { db, paths, sessions, author } = deps;
  const specify = deps.specify ?? runSpecKit;
  const loadPhases = deps.phases ?? loadWorkflowPhases;

  const q = {
    project: db.prepare<[string], ProjectRow>(
      'SELECT slug, status, workflow_mode FROM projects WHERE id = ?',
    ),
    run: db.prepare<[string], RunRow>('SELECT * FROM workflow_runs WHERE id = ?'),
    runsOf: db.prepare<[string], RunRow>(
      'SELECT * FROM workflow_runs WHERE project_id = ? ORDER BY created_at DESC, rowid DESC',
    ),
    active: db.prepare<[string], { id: string }>(
      "SELECT id FROM workflow_runs WHERE project_id = ? AND status != 'approved' LIMIT 1",
    ),
    passedOnce: db.prepare<[string], { artifacts: string }>(
      'SELECT artifacts FROM workflow_runs WHERE project_id = ?',
    ),
    insert: db.prepare(
      `INSERT INTO workflow_runs (id, project_id, session_id, feature_name, description, phase,
         status, artifacts) VALUES (@id, @projectId, @sessionId, @featureName, @description,
         @phase, 'pending', @artifacts)`,
    ),
    update: db.prepare(
      `UPDATE workflow_runs SET phase = @phase, status = @status, artifacts = @artifacts,
         current_task = @currentTask, run_all = @runAll, error = @error,
         feature_dir = @featureDir, branch = @branch, updated_at = ${NOW} WHERE id = @id`,
    ),
    remove: db.prepare<[string]>('DELETE FROM workflow_runs WHERE id = ?'),
    recover: db.prepare(
      `UPDATE workflow_runs SET status = 'failed', current_task = NULL, run_all = 0,
         error = 'El servidor se reinició mientras corría esta fase.', updated_at = ${NOW}
       WHERE status = 'running'`,
    ),
  };

  // A restart kills the CLI: a phase left running would never finish.
  q.recover.run();

  const stateOf = (row: RunRow): RunState => {
    try {
      return runStateSchema.parse(JSON.parse(row.artifacts));
    } catch {
      return { passed: [], phases: [], usesSpecKit: false };
    }
  };

  function mustRun(id: string): RunRow {
    const row = q.run.get(id);
    if (!row) throw new WorkflowError('workflow_not_found', 'workflow not found');
    const project = q.project.get(row.project_id);
    if (!project || project.status === 'archived') {
      throw new WorkflowError('workflow_not_found', 'workflow not found');
    }
    return row;
  }

  const repoStore = createRepoStore(db);

  /**
   * Commits what a phase or task left, with the same message, in every repo of the project
   * that changed (F5): each repo in its own history. The project folder itself is not a repo
   * once there are several (F18), so its files (specs, .specify) are never committed.
   */
  async function commitEveryRepo(
    projectId: string,
    resolve: (relativePath: string) => Promise<string>,
    message: string,
  ): Promise<void> {
    for (const repo of repoStore.list(projectId)) {
      if (!repo.principal && repo.status !== 'ready') continue;
      await commitPending(await openProjectGit(await resolve(repo.path)), author, message);
    }
  }

  function projectOf(projectId: string) {
    const project = q.project.get(projectId);
    if (!project || project.status === 'archived') {
      throw new WorkflowError('project_not_found', 'project not found');
    }
    if (project.status !== 'ready') {
      throw new WorkflowError('project_not_ready', 'project not ready');
    }
    const slug = project.slug;
    return {
      project,
      dir: paths.projectDir(slug),
      resolve: (relativePath: string) => paths.resolveInProject(slug, relativePath),
    };
  }

  const phaseOf = (row: RunRow, state: RunState): WorkflowPhase => {
    const phase = state.phases.find((p) => p.id === row.phase);
    if (!phase) throw new WorkflowError('invalid_config', 'the phase no longer exists');
    return phase;
  };

  /** A path of the config with {feature} filled in; null while there is no feature folder. */
  const fill = (template: string, row: RunRow): string | null => {
    if (!template.includes('{feature}')) return template;
    return row.feature_dir === null ? null : template.split('{feature}').join(row.feature_dir);
  };

  async function readCapped(
    resolve: (p: string) => Promise<string>,
    relativePath: string,
  ): Promise<{ content: string; truncated: boolean } | null> {
    const absolute = await resolve(relativePath);
    const info = await stat(absolute).catch(() => null);
    if (!info?.isFile()) return null;
    const handle = await open(absolute, 'r');
    try {
      const buffer = Buffer.alloc(Math.min(info.size, MAX_ARTIFACT_BYTES));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      return {
        content: buffer.subarray(0, bytesRead).toString('utf8'),
        truncated: info.size > MAX_ARTIFACT_BYTES,
      };
    } finally {
      await handle.close();
    }
  }

  async function tasksOf(row: RunRow, phase: WorkflowPhase): Promise<WorkflowTask[] | null> {
    if (!phase.tasks) return null;
    const file = fill(phase.tasks.file, row);
    if (file === null) return null;
    const project = q.project.get(row.project_id);
    if (!project) return null;
    const read = await readCapped((p) => paths.resolveInProject(project.slug, p), file).catch(
      () => null,
    );
    return read ? parseTasks(read.content) : null;
  }

  async function toDto(row: RunRow): Promise<WorkflowRunDto> {
    const state = stateOf(row);
    const phase = state.phases.find((p) => p.id === row.phase);
    return {
      id: row.id,
      projectId: row.project_id,
      sessionId: row.session_id,
      featureName: row.feature_name,
      description: row.description,
      featureDir: row.feature_dir,
      branch: row.branch,
      phases: state.phases,
      phase: row.phase,
      status: row.status,
      passed: state.passed,
      currentTask: row.current_task,
      runAll: row.run_all === 1,
      tasks: phase ? await tasksOf(row, phase) : null,
      error: row.error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function save(
    row: RunRow,
    changes: Partial<
      Pick<
        RunRow,
        'phase' | 'status' | 'current_task' | 'run_all' | 'error' | 'feature_dir' | 'branch'
      >
    > & { state?: RunState },
  ): RunRow {
    const next = { ...row, ...changes };
    q.update.run({
      id: row.id,
      phase: next.phase,
      status: next.status,
      artifacts: JSON.stringify(changes.state ?? stateOf(row)),
      currentTask: next.current_task,
      runAll: next.run_all,
      error: next.error,
      featureDir: next.feature_dir,
      branch: next.branch,
    });
    const saved = mustRun(row.id);
    void toDto(saved).then(
      (dto) => deps.onUpdate?.(saved.project_id, dto),
      (error: unknown) => deps.onError?.(error, 'workflow update'),
    );
    return saved;
  }

  /** Points Spec Kit's scripts at this feature: another feature may have moved the pointer. */
  async function pointAtFeature(row: RunRow, resolve: (p: string) => Promise<string>) {
    if (row.feature_dir === null) return;
    await mkdir(await resolve('.specify'), { recursive: true });
    await writeFile(
      await resolve('.specify/feature.json'),
      `${JSON.stringify({ feature_directory: row.feature_dir })}\n`,
    );
  }

  /** The folder Spec Kit wrote in .specify/feature.json after /speckit-specify. */
  async function readFeatureDir(resolve: (p: string) => Promise<string>): Promise<string | null> {
    const raw = await readFile(await resolve('.specify/feature.json'), 'utf8').catch(() => null);
    if (raw === null) return null;
    let value: unknown;
    try {
      value = (JSON.parse(raw) as { feature_directory?: unknown }).feature_directory;
    } catch {
      return null;
    }
    if (typeof value !== 'string') return null;
    const dir = value.replace(/\/+$/, '');
    if (!FEATURE_DIR.test(dir)) return null;
    const info = await stat(await resolve(dir)).catch(() => null);
    return info?.isDirectory() ? dir : null;
  }

  /** Sends one prompt of the run to its chat; the outcome moves the run on. */
  function launch(
    row: RunRow,
    prompt: string,
    options: { task: string | null; runAll: boolean; commitAs: string | null },
  ): RunRow {
    const { dir, resolve } = projectOf(row.project_id);
    const state = stateOf(row);
    let sessionId = row.session_id;
    if (sessionId === null) {
      sessionId = sessions.create(row.project_id, `Spec: ${row.feature_name}`).id;
      db.prepare('UPDATE workflow_runs SET session_id = ? WHERE id = ?').run(sessionId, row.id);
    }
    const running = save(row, {
      status: 'running',
      current_task: options.task,
      run_all: options.runAll ? 1 : 0,
      error: null,
    });

    const sent = sessions.send(sessionId, prompt, {
      // Both hooks run in the project's queue slot: no other turn touches the folder.
      beforeTurn: async () => {
        if (state.usesSpecKit && !(await hasSpecKit(resolve))) {
          try {
            await installSpecKit(dir, resolve, specify);
          } catch {
            throw new Error('no se pudo instalar Spec Kit en el proyecto (specify init falló)');
          }
          // Only a project folder that is a repo (one repo) holds the install in its history.
          if ((repoStore.get(row.project_id, MAIN_REPO_ID)?.path ?? '') === '') {
            await commitPending(await openProjectGit(dir), author, SPECKIT_COMMIT);
          }
        }
        await pointAtFeature(mustRun(row.id), resolve);
      },
      afterTurn: async (outcome) => {
        await settle(row.id, outcome, options, resolve);
      },
    });
    sent.done.catch((error: unknown) => {
      // The turn crashed before its hooks: the run must not stay running.
      deps.onError?.(error, 'workflow turn');
      try {
        const current = q.run.get(row.id);
        if (current?.status === 'running') {
          save(current, {
            status: 'failed',
            current_task: null,
            run_all: 0,
            error: 'El turno falló.',
          });
        }
      } catch (inner) {
        deps.onError?.(inner, 'workflow turn');
      }
    });
    return running;
  }

  /** After a phase's turn (in the slot): record the outcome and go on with the tasks. */
  async function settle(
    id: string,
    outcome: TurnOutcome,
    options: { task: string | null; runAll: boolean; commitAs: string | null },
    resolve: (p: string) => Promise<string>,
  ): Promise<void> {
    const row = q.run.get(id);
    if (!row || row.status !== 'running') return;
    if (outcome.status !== 'completed') {
      save(row, {
        status: 'failed',
        current_task: null,
        run_all: 0,
        error:
          outcome.status === 'stopped'
            ? 'Detuviste la fase antes de que terminara.'
            : outcome.status === 'sandbox_unavailable'
              ? 'El sandbox del pod no arrancó.'
              : (outcome.error ?? 'Claude no terminó la fase.'),
      });
      return;
    }

    let current = row;
    if (current.feature_dir === null) {
      const featureDir = await readFeatureDir(resolve);
      if (featureDir !== null) {
        current = save(current, {
          feature_dir: featureDir,
          branch: featureDir.slice('specs/'.length),
        });
      }
    }
    const state = stateOf(current);
    const phase = phaseOf(current, state);
    if (phase.artifact?.includes('{feature}') && current.feature_dir === null) {
      save(current, {
        status: 'failed',
        current_task: null,
        run_all: 0,
        error: 'No se encontró la carpeta de la feature (.specify/feature.json).',
      });
      return;
    }

    // Each phase leaves its own commit (the spec, the plan...), each task too.
    const commitAs =
      options.commitAs ??
      (phase.artifact !== null ? `docs(${current.branch ?? 'spec'}): ${phase.id}` : null);
    if (commitAs !== null) await commitEveryRepo(row.project_id, resolve, commitAs);

    if (options.task !== null && options.runAll && phase.tasks) {
      // The next pending task after this one: a task Claude left unmarked is not retried
      // in a loop (it shows as pending; run it alone).
      const tasks = (await tasksOf(current, phase)) ?? [];
      const at = tasks.findIndex((t) => t.id === options.task);
      const next = tasks.slice(at + 1).find((t) => !t.done);
      if (next) {
        // Queued behind this turn: the next task starts when this slot ends.
        launch(current, phase.tasks.prompt.split('{task}').join(next.id), {
          task: next.id,
          runAll: true,
          commitAs: taskCommit(current, next),
        });
        return;
      }
    }
    save(current, { status: 'awaiting_approval', current_task: null, run_all: 0, error: null });
  }

  const taskCommit = (row: RunRow, task: WorkflowTask): string =>
    `feat(${row.branch ?? 'spec'}): ${task.id} ${task.text}`.slice(0, 200);

  function phasePrompt(row: RunRow, phase: WorkflowPhase): string {
    return phase.prompt.split('{description}').join(row.description);
  }

  function nextPhase(state: RunState, from: number): WorkflowPhase | undefined {
    return state.phases.slice(from).find((p) => !(p.once && state.passed.includes(p.id)));
  }

  async function runPhase(row: RunRow, taskId?: string): Promise<RunRow> {
    const state = stateOf(row);
    const phase = phaseOf(row, state);
    if (row.status === 'running') throw new WorkflowError('workflow_running', 'phase is running');
    const canRun =
      row.status === 'pending' ||
      row.status === 'failed' ||
      (row.status === 'awaiting_approval' && phase.tasks !== null);
    if (!canRun) throw new WorkflowError('invalid_state', 'the phase cannot run now');

    if (phase.tasks) {
      const tasks = await tasksOf(row, phase);
      if (tasks && tasks.length > 0) {
        const task = taskId ? tasks.find((t) => t.id === taskId) : tasks.find((t) => !t.done);
        if (!task) {
          throw taskId
            ? new WorkflowError('task_not_found', 'task not found')
            : new WorkflowError('no_pending_tasks', 'every task is done');
        }
        return launch(row, phase.tasks.prompt.split('{task}').join(task.id), {
          task: task.id,
          runAll: taskId === undefined,
          commitAs: taskCommit(row, task),
        });
      }
      if (taskId) throw new WorkflowError('task_not_found', 'task not found');
    }
    return launch(row, phasePrompt(row, phase), { task: null, runAll: false, commitAs: null });
  }

  return {
    async start(projectId, description) {
      const { project, resolve } = projectOf(projectId);
      if (project.workflow_mode !== 'spec') {
        throw new WorkflowError('not_spec_project', 'the project is not Spec-Driven');
      }
      if (q.active.get(projectId)) {
        throw new WorkflowError('workflow_active', 'another feature is in progress');
      }
      let loaded: { phases: readonly WorkflowPhase[]; usesSpecKit: boolean };
      try {
        loaded = await loadPhases(resolve);
      } catch (error) {
        // The message goes to the PWA: only our own Spanish ones.
        throw new WorkflowError(
          'invalid_config',
          error instanceof WorkflowConfigError
            ? error.message
            : 'No se pudo leer devpod.workflow.json',
        );
      }
      // Phases done once per project (the constitution) are skipped after the first feature.
      const passedBefore = new Set<string>();
      for (const other of q.passedOnce.all(projectId)) {
        try {
          for (const id of runStateSchema.parse(JSON.parse(other.artifacts)).passed) {
            passedBefore.add(id);
          }
        } catch {
          // An unreadable row passes nothing.
        }
      }
      const state: RunState = {
        phases: [...loaded.phases],
        usesSpecKit: loaded.usesSpecKit,
        passed: loaded.phases.filter((p) => p.once && passedBefore.has(p.id)).map((p) => p.id),
      };
      const first = nextPhase(state, 0);
      if (!first) throw new WorkflowError('invalid_config', 'no phase to run');

      const id = randomUUID();
      const clean = description.trim();
      const featureName = featureNameOf(clean);
      // Checked and inserted with no await in between: two starts cannot both pass.
      if (q.active.get(projectId)) {
        throw new WorkflowError('workflow_active', 'another feature is in progress');
      }
      q.insert.run({
        id,
        projectId,
        sessionId: null,
        featureName,
        description: clean,
        phase: first.id,
        artifacts: JSON.stringify(state),
      });
      return toDto(await runPhase(mustRun(id)));
    },

    async get(id) {
      try {
        return await toDto(mustRun(id));
      } catch (error) {
        if (error instanceof WorkflowError) return undefined;
        throw error;
      }
    },

    async listForProject(projectId) {
      const project = q.project.get(projectId);
      if (!project || project.status === 'archived') {
        throw new WorkflowError('project_not_found', 'project not found');
      }
      return Promise.all(q.runsOf.all(projectId).map(toDto));
    },

    async run(id, options = {}) {
      return toDto(await runPhase(mustRun(id), options.taskId));
    },

    async approve(id, options = {}) {
      const row = mustRun(id);
      const state = stateOf(row);
      const phase = phaseOf(row, state);
      if (row.status === 'running') throw new WorkflowError('workflow_running', 'phase is running');
      if (row.status === 'approved') throw new WorkflowError('invalid_state', 'already done');
      if (options.skip) {
        if (!phase.optional) throw new WorkflowError('phase_not_optional', 'phase is required');
      } else if (row.status !== 'awaiting_approval') {
        throw new WorkflowError('invalid_state', 'the phase has no result to approve');
      }
      const passed: RunState = { ...state, passed: [...state.passed, phase.id] };
      const index = state.phases.findIndex((p) => p.id === phase.id);
      const next = nextPhase(passed, index + 1);
      if (!next) {
        return toDto(
          save(row, {
            state: passed,
            status: 'approved',
            current_task: null,
            run_all: 0,
            error: null,
          }),
        );
      }
      const moved = save(row, {
        state: passed,
        phase: next.id,
        status: 'pending',
        current_task: null,
        run_all: 0,
        error: null,
      });
      // Approving launches the next phase; optional and task phases wait for you to choose.
      if (next.optional || next.tasks !== null) return toDto(moved);
      return toDto(await runPhase(moved));
    },

    async revise(id, comments) {
      const row = mustRun(id);
      const state = stateOf(row);
      const phase = phaseOf(row, state);
      if (row.status === 'running') throw new WorkflowError('workflow_running', 'phase is running');
      if (row.status !== 'awaiting_approval' && row.status !== 'failed') {
        throw new WorkflowError('invalid_state', 'nothing to revise');
      }
      const text = comments.trim();
      const file = phase.artifact === null ? null : fill(phase.artifact, row);
      // Revisions edit the phase's file: running /speckit-specify again would start another
      // feature. Without a file yet, the phase runs again with the comments added.
      const prompt =
        file === null
          ? `${phasePrompt(row, phase)}\n\n${text}`
          : `Revise ${file} (phase "${phase.name}" of this feature) following my comments below, and update that file. Do not start another feature or move to another phase.\n\nComments:\n${text}`;
      return toDto(
        launch(row, prompt, {
          task: null,
          runAll: false,
          commitAs: phase.tasks
            ? `fix(${row.branch ?? 'spec'}): revise ${phase.id}`
            : phase.artifact !== null
              ? `docs(${row.branch ?? 'spec'}): revise ${phase.id}`
              : null,
        }),
      );
    },

    async artifact(id, phaseId) {
      const row = mustRun(id);
      const state = stateOf(row);
      const phase = phaseId
        ? state.phases.find((p) => p.id === phaseId)
        : state.phases.find((p) => p.id === row.phase);
      if (!phase) throw new WorkflowError('no_artifact', 'unknown phase');
      if (phase.artifact === null) throw new WorkflowError('no_artifact', 'phase has no file');
      const file = fill(phase.artifact, row);
      if (file === null) throw new WorkflowError('artifact_missing', 'no feature folder yet');
      const project = projectOf(row.project_id);
      const read = await readCapped(project.resolve, file);
      if (!read) throw new WorkflowError('artifact_missing', 'the file does not exist yet');
      return { phase: phase.id, path: file, ...read };
    },

    remove(id) {
      const row = mustRun(id);
      if (row.status === 'running') throw new WorkflowError('workflow_running', 'phase is running');
      q.remove.run(id);
    },
  };
}
