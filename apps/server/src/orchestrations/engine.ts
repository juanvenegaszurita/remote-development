import { randomUUID } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import {
  planOrchestration,
  type FlowEdge,
  type OrchestrationDto,
  type OrchestrationInput,
  type OrchestrationRun,
  type OrchestrationStep,
} from '@devpod/shared';
import type { SessionService } from '../agent/sessions.js';
import type { TurnOutcome } from '../agent/runner.js';
import type { AgentStore } from '../agents/store.js';

export type OrchestrationErrorCode =
  | 'orchestration_not_found'
  | 'orchestration_exists'
  | 'invalid_orchestration'
  | 'project_not_found'
  | 'project_not_ready'
  | 'orchestration_running'
  | 'run_not_found';

export class OrchestrationError extends Error {
  override name = 'OrchestrationError';
  constructor(
    readonly code: OrchestrationErrorCode,
    message: string,
    /** For invalid_orchestration: what is wrong with the diagram, in Spanish. */
    readonly errors: string[] = [],
  ) {
    super(message);
  }
}

/** What a step hands to the next ones. */
export const STEP_OUTPUT_LIMIT = 6000;

interface OrchestrationRow {
  id: string;
  name: string;
  description: string;
  source: string;
  created_at: string;
  updated_at: string;
}

interface RunRow {
  id: string;
  orchestration_id: string | null;
  project_id: string;
  session_id: string | null;
  name: string;
  source: string;
  task: string;
  status: OrchestrationRun['status'];
  steps: string;
  error: string | null;
  created_at: string;
  updated_at: string;
}

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;

const toOrchestration = (row: OrchestrationRow): OrchestrationDto => ({
  id: row.id,
  name: row.name,
  description: row.description,
  source: row.source,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toRun = (row: RunRow): OrchestrationRun => ({
  id: row.id,
  orchestrationId: row.orchestration_id,
  projectId: row.project_id,
  sessionId: row.session_id,
  name: row.name,
  source: row.source,
  task: row.task,
  status: row.status,
  steps: JSON.parse(row.steps) as OrchestrationStep[],
  error: row.error,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

/** The message of one step: the task, this step's part and what the earlier steps handed over. */
export function stepPrompt(
  run: Pick<OrchestrationRun, 'name' | 'task' | 'steps'>,
  step: OrchestrationStep,
  edges: readonly FlowEdge[],
): string {
  const index = run.steps.findIndex((s) => s.id === step.id) + 1;
  const inputs = edges
    .filter((edge) => edge.to === step.id)
    .map((edge) => ({ edge, from: run.steps.find((s) => s.id === edge.from) }))
    .filter((input) => input.from !== undefined);
  const lines = [
    `Orquestación «${run.name}» · paso ${index} de ${run.steps.length} · agente ${step.agent}`,
    '',
    'Tarea:',
    run.task,
    '',
    'Tu parte en este paso:',
    step.instruction || 'Haz tu parte de la tarea según tus instrucciones.',
  ];
  if (inputs.length > 0) {
    lines.push('', 'Lo que entregaron los pasos anteriores:');
    for (const { edge, from } of inputs) {
      lines.push(
        '',
        `### ${from?.agent ?? edge.from} (${edge.from})${edge.label ? ` — ${edge.label}` : ''}`,
        from?.output?.trim() || '(no dejó resumen)',
      );
    }
  }
  lines.push(
    '',
    'Trabajas en la carpeta del proyecto, la misma de los otros pasos: sus cambios ya están en los archivos. No hagas push. Termina con un resumen breve de lo que hiciste: es lo que recibe el paso siguiente.',
  );
  return lines.join('\n');
}

export interface OrchestrationEngineDeps {
  db: Database;
  sessions: Pick<SessionService, 'create' | 'send' | 'stop'>;
  agents: AgentStore;
  onError?: (error: unknown, context: string) => void;
}

export type OrchestrationEngine = ReturnType<typeof createOrchestrationEngine>;

/**
 * Global orchestrations and their runs (F10-02). A run is a conversation of the project
 * where each node of the diagram is one turn as its agent (a new Claude session each), in
 * topological order. The project's queue keeps them one at a time, as every turn.
 */
export function createOrchestrationEngine(deps: OrchestrationEngineDeps) {
  const { db, sessions, agents } = deps;
  const q = {
    all: db.prepare<[], OrchestrationRow>('SELECT * FROM orchestrations ORDER BY name'),
    get: db.prepare<[string], OrchestrationRow>('SELECT * FROM orchestrations WHERE id = ?'),
    byName: db.prepare<[string], { id: string }>('SELECT id FROM orchestrations WHERE name = ?'),
    insert: db.prepare<[string, string, string, string]>(
      'INSERT INTO orchestrations (id, name, description, source) VALUES (?, ?, ?, ?)',
    ),
    update: db.prepare<[string, string, string, string]>(
      `UPDATE orchestrations SET name = ?, description = ?, source = ?, updated_at = ${NOW}
       WHERE id = ?`,
    ),
    remove: db.prepare<[string]>('DELETE FROM orchestrations WHERE id = ?'),
    project: db.prepare<[string], { status: string }>('SELECT status FROM projects WHERE id = ?'),
    run: db.prepare<[string], RunRow>('SELECT * FROM orchestration_runs WHERE id = ?'),
    runsOf: db.prepare<[string], RunRow>(
      `SELECT * FROM orchestration_runs WHERE project_id = ?
       ORDER BY created_at DESC, rowid DESC LIMIT 20`,
    ),
    runningOf: db.prepare<[string], { id: string }>(
      "SELECT id FROM orchestration_runs WHERE project_id = ? AND status = 'running'",
    ),
    saveRun: db.prepare<[string, string, string | null, string]>(
      `UPDATE orchestration_runs SET status = ?, steps = ?, error = ?, updated_at = ${NOW}
       WHERE id = ?`,
    ),
  };
  const insertRun = db.prepare<[string, string, string, string, string, string, string, string]>(
    `INSERT INTO orchestration_runs
       (id, orchestration_id, project_id, session_id, name, source, task, status, steps)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?)`,
  );
  /** Edges of each running run's diagram, kept while it runs. */
  const edgesOf = new Map<string, FlowEdge[]>();

  // A restart killed the step that was running: those runs end here.
  db.transaction(() => {
    const interrupted = db
      .prepare<[], RunRow>("SELECT * FROM orchestration_runs WHERE status = 'running'")
      .all();
    for (const row of interrupted) {
      const steps = (JSON.parse(row.steps) as OrchestrationStep[]).map((s) =>
        s.status === 'running' ? { ...s, status: 'failed' as const } : s,
      );
      q.saveRun.run(
        'failed',
        JSON.stringify(steps),
        'El servidor se reinició mientras corría la orquestación.',
        row.id,
      );
    }
  })();

  function must(id: string): OrchestrationRow {
    const row = q.get.get(id);
    if (!row) throw new OrchestrationError('orchestration_not_found', 'not found');
    return row;
  }

  function validate(source: string) {
    const plan = planOrchestration(
      source,
      agents.list().map((a) => a.name),
    );
    if (!plan.ok) {
      throw new OrchestrationError('invalid_orchestration', plan.errors.join(' '), plan.errors);
    }
    return plan;
  }

  function mustRun(id: string): OrchestrationRun {
    const row = q.run.get(id);
    if (!row) throw new OrchestrationError('run_not_found', 'run not found');
    return toRun(row);
  }

  function save(run: OrchestrationRun): void {
    q.saveRun.run(run.status, JSON.stringify(run.steps), run.error, run.id);
  }

  /** The step outcome moves the run on: the next step, or its end. */
  function settle(runId: string, stepId: string, outcome: TurnOutcome): void {
    const run = mustRun(runId);
    const step = run.steps.find((s) => s.id === stepId);
    if (!step) return;
    const output = outcome.result?.result ?? null;
    step.output = output === null ? null : output.slice(0, STEP_OUTPUT_LIMIT);
    if (run.status !== 'running') {
      // Stopped from the PWA while this step waited or ran.
      step.status = outcome.status === 'completed' ? 'completed' : 'stopped';
      save(run);
      return;
    }
    if (outcome.status === 'completed') {
      step.status = 'completed';
      save(run);
      launchNext(runId);
      return;
    }
    step.status = outcome.status === 'stopped' ? 'stopped' : 'failed';
    run.status = outcome.status === 'stopped' ? 'stopped' : 'failed';
    run.error =
      outcome.status === 'stopped'
        ? `Se detuvo en el paso ${step.id} (${step.agent}).`
        : `Falló el paso ${step.id} (${step.agent})${outcome.error ? `: ${outcome.error}` : '.'}`;
    save(run);
    edgesOf.delete(runId);
  }

  function launchNext(runId: string): void {
    const run = mustRun(runId);
    if (run.status !== 'running') return;
    const step = run.steps.find((s) => s.status === 'pending');
    if (!step) {
      run.status = 'completed';
      save(run);
      edgesOf.delete(runId);
      return;
    }
    if (run.sessionId === null) {
      run.status = 'failed';
      run.error = 'Se borró la conversación de la orquestación.';
      save(run);
      edgesOf.delete(runId);
      return;
    }
    step.status = 'running';
    save(run);
    const prompt = stepPrompt(run, step, edgesOf.get(runId) ?? []);
    try {
      const sent = sessions.send(run.sessionId, prompt, {
        agent: step.agent,
        // A step that was still waiting when the run was stopped does not start.
        beforeTurn: () => {
          if (mustRun(runId).status !== 'running') {
            return Promise.reject(new Error('la orquestación se detuvo'));
          }
          return Promise.resolve();
        },
      });
      sent.done.then(
        (outcome) => settle(runId, step.id, outcome),
        (error: unknown) => {
          deps.onError?.(error, 'orchestration step');
          settle(runId, step.id, {
            status: 'failed',
            exitCode: null,
            signal: null,
            claudeSessionId: null,
            result: null,
            stderr: '',
            warnings: [],
            error: 'el turno terminó con un error interno',
          });
        },
      );
    } catch (error) {
      deps.onError?.(error, 'orchestration step');
      step.status = 'failed';
      run.status = 'failed';
      run.error = 'No se pudo enviar el paso a la conversación.';
      save(run);
      edgesOf.delete(runId);
    }
  }

  return {
    list: (): OrchestrationDto[] => q.all.all().map(toOrchestration),
    get: (id: string): OrchestrationDto => toOrchestration(must(id)),

    create(input: OrchestrationInput): OrchestrationDto {
      validate(input.source);
      if (q.byName.get(input.name)) {
        throw new OrchestrationError('orchestration_exists', 'name taken');
      }
      const id = randomUUID();
      q.insert.run(id, input.name, input.description, input.source);
      return toOrchestration(must(id));
    },

    update(id: string, input: OrchestrationInput): OrchestrationDto {
      must(id);
      validate(input.source);
      const other = q.byName.get(input.name);
      if (other && other.id !== id) {
        throw new OrchestrationError('orchestration_exists', 'name taken');
      }
      q.update.run(input.name, input.description, input.source, id);
      return toOrchestration(must(id));
    },

    remove(id: string): void {
      must(id);
      q.remove.run(id);
    },

    /** Starts an orchestration in a project: a new conversation, then its first step. */
    start(projectId: string, orchestrationId: string, task: string): OrchestrationRun {
      const project = q.project.get(projectId);
      if (!project || project.status === 'archived') {
        throw new OrchestrationError('project_not_found', 'project not found');
      }
      if (project.status !== 'ready') {
        throw new OrchestrationError('project_not_ready', 'project not ready');
      }
      const orchestration = must(orchestrationId);
      // Checked again: an agent may have been deleted since it was saved.
      const plan = validate(orchestration.source);
      if (q.runningOf.get(projectId)) {
        throw new OrchestrationError('orchestration_running', 'a run is going on');
      }
      const byId = new Map(plan.graph.nodes.map((n) => [n.id, n]));
      const steps: OrchestrationStep[] = plan.order.map((id) => {
        const node = byId.get(id);
        return {
          id,
          agent: node?.agent ?? '',
          instruction: node?.instruction ?? '',
          status: 'pending',
          output: null,
        };
      });
      const session = sessions.create(projectId, `Orquestación: ${orchestration.name}`);
      const runId = randomUUID();
      insertRun.run(
        runId,
        orchestration.id,
        projectId,
        session.id,
        orchestration.name,
        orchestration.source,
        task,
        JSON.stringify(steps),
      );
      edgesOf.set(runId, plan.graph.edges);
      launchNext(runId);
      return mustRun(runId);
    },

    /** The project's latest runs, newest first. */
    runs(projectId: string): OrchestrationRun[] {
      return q.runsOf.all(projectId).map(toRun);
    },

    getRun: (runId: string): OrchestrationRun => mustRun(runId),

    /** Stops a run: its running step is stopped and the next ones do not start. */
    stop(runId: string): OrchestrationRun {
      const run = mustRun(runId);
      if (run.status !== 'running') return run;
      run.status = 'stopped';
      run.error = 'Detenida desde la PWA.';
      save(run);
      edgesOf.delete(runId);
      if (run.sessionId !== null) sessions.stop(run.sessionId);
      return mustRun(runId);
    },
  };
}
