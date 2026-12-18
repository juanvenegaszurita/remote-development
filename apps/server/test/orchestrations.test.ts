import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import {
  orchestrationDtoSchema,
  orchestrationRunSchema,
  type OrchestrationRun,
} from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgentStore, type AgentStore } from '../src/agents/store.js';
import { TurnQueue } from '../src/agent/queue.js';
import { createRunner } from '../src/agent/runner.js';
import { createSessionService, type SessionService } from '../src/agent/sessions.js';
import { buildApp } from '../src/app.js';
import type { Database } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import {
  createOrchestrationEngine,
  stepPrompt,
  type OrchestrationEngine,
} from '../src/orchestrations/engine.js';
import { createProjectPaths } from '../src/projects/paths.js';
import type { ProjectService } from '../src/projects/service.js';
import { openAccess } from './helpers/auth.js';

const FAKE = join(import.meta.dirname, 'helpers', 'fake-claude.mjs');
const projects: ProjectService = {
  list: () => [],
  get: () => undefined,
  create: () => Promise.reject(new Error('x')),
  removeFailed: () => Promise.reject(new Error('x')),
  purge: () => Promise.reject(new Error('not used')),
  remove: () => Promise.reject(new Error('x')),
  update: () => Promise.reject(new Error('x')),
  archive: () => {
    throw new Error('x');
  },
};

let root: string;
let db: Database;
let agents: AgentStore;
let sessions: SessionService;
let engine: OrchestrationEngine;

const GRAPH = `flowchart TD
  plan[planner: divide la tarea] --> api[coder: la API] & web[coder: la web]
  api -->|contrato| review[reviewer]
  web --> review`;

function addAgent(name: string) {
  agents.create({
    name,
    description: `Agente ${name}`,
    prompt: `Eres ${name}.`,
    tools: null,
    model: 'inherit',
  });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'devpod-orch-test-'));
  db = new BetterSqlite3(':memory:');
  db.pragma('foreign_keys = ON');
  migrate(db);
  agents = createAgentStore(db);
  for (const name of ['planner', 'coder', 'reviewer']) addAgent(name);
  sessions = createSessionService({
    db,
    paths: createProjectPaths(root),
    runner: createRunner({ command: [process.execPath, FAKE], env: { PATH: process.env['PATH'] } }),
    queue: new TurnQueue(),
    agents: () => agents.definitions(),
  });
  engine = createOrchestrationEngine({ db, sessions, agents });
  db.prepare(
    "INSERT INTO projects (id, slug, name, repo_url, status) VALUES ('p1', 'alpha', 'Alpha', 'u', 'ready')",
  ).run();
  mkdirSync(join(root, 'alpha'));
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const app = () => buildApp({ auth: openAccess, projects, orchestrations: engine });
const steps = () => {
  const file = join(root, 'alpha', '.fake-claude-steps');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { agent: string; prompt: string });
};

async function until(runId: string, done: (run: OrchestrationRun) => boolean) {
  for (let i = 0; i < 200; i++) {
    const run = engine.getRun(runId);
    if (done(run)) return run;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('the run did not finish');
}

describe('/api/orchestrations', () => {
  it('saves a valid diagram and refuses an invalid one with its errors', async () => {
    const created = await app().inject({
      method: 'POST',
      url: '/api/orchestrations',
      payload: { name: 'API y web', source: GRAPH },
    });
    expect(created.statusCode).toBe(201);
    const saved = orchestrationDtoSchema.parse(created.json());
    expect(saved).toMatchObject({ name: 'API y web', description: '' });

    const bad = await app().inject({
      method: 'POST',
      url: '/api/orchestrations',
      payload: { name: 'Mala', source: 'flowchart TD\n a[ghost] --> b[coder] --> a' },
    });
    expect(bad.statusCode).toBe(422);
    expect(bad.json()).toMatchObject({
      error: 'invalid_orchestration',
      field: 'source',
      errors: ['El nodo a usa el agente «ghost», que no existe.'],
    });

    const dup = await app().inject({
      method: 'POST',
      url: '/api/orchestrations',
      payload: { name: 'API y web', source: GRAPH },
    });
    expect(dup.json()).toMatchObject({ error: 'orchestration_exists' });

    const edited = await app().inject({
      method: 'PATCH',
      url: `/api/orchestrations/${saved.id}`,
      payload: {
        name: 'Solo revisar',
        description: 'Una pasada',
        source: 'flowchart LR\n reviewer',
      },
    });
    expect(edited.json()).toMatchObject({ name: 'Solo revisar', description: 'Una pasada' });
    expect(
      (await app().inject({ method: 'DELETE', url: `/api/orchestrations/${saved.id}` })).statusCode,
    ).toBe(204);
    expect((await app().inject({ method: 'GET', url: '/api/orchestrations' })).json()).toEqual([]);
  });
});

describe('running an orchestration', () => {
  it('runs each node as its agent, in order, handing the answers to the next nodes', async () => {
    const orchestration = engine.create({ name: 'API y web', description: '', source: GRAPH });
    const res = await app().inject({
      method: 'POST',
      url: `/api/projects/p1/orchestrations/${orchestration.id}/run`,
      payload: { task: 'Agregar login con Google' },
    });
    expect(res.statusCode).toBe(201);
    const started = orchestrationRunSchema.parse(res.json());
    expect(started.steps.map((s) => s.id)).toEqual(['plan', 'api', 'web', 'review']);
    expect(sessions.get(started.sessionId ?? '')?.title).toBe('Orquestación: API y web');

    const run = await until(started.id, (r) => r.status !== 'running');
    expect(run.status).toBe('completed');
    expect(run.steps.map((s) => `${s.id}:${s.status}`)).toEqual([
      'plan:completed',
      'api:completed',
      'web:completed',
      'review:completed',
    ]);
    expect(steps().map((s) => s.agent)).toEqual(['planner', 'coder', 'coder', 'reviewer']);
    const review = steps()[3]?.prompt ?? '';
    expect(review).toContain('paso 4 de 4 · agente reviewer');
    expect(review).toContain('Agregar login con Google');
    expect(review).toContain('### coder (api) — contrato');
    expect(review).toContain(run.steps[1]?.output ?? 'x');
    expect(review).toContain('### coder (web)');
    expect(review).not.toContain('### planner');
    expect(steps()[1]?.prompt).toContain('Tu parte en este paso:\nla API');

    // The runs of the project, newest first.
    const list = await app().inject({ method: 'GET', url: '/api/projects/p1/orchestration-runs' });
    expect((list.json() as { id: string }[]).map((r) => r.id)).toEqual([started.id]);
  });

  it('a failing step ends the run; the next steps do not run', async () => {
    const orchestration = engine.create({
      name: 'Falla',
      description: '',
      source: 'flowchart TD\n a[planner] --> b[coder: FAIL-STEP] --> c[reviewer]',
    });
    const started = engine.start('p1', orchestration.id, 'tarea');
    const run = await until(started.id, (r) => r.status !== 'running');
    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/Falló el paso b \(coder\)/);
    expect(run.steps.map((s) => s.status)).toEqual(['completed', 'failed', 'pending']);
    expect(steps().map((s) => s.agent)).toEqual(['planner', 'coder']);
  });

  it('one run at a time per project; stopping it keeps the next steps from starting', async () => {
    agents.create({ name: 'lento', description: 'x', prompt: 'x', tools: null, model: 'inherit' });
    const orchestration = engine.create({
      name: 'Dos',
      description: '',
      source: 'flowchart TD\n a[planner] --> b[coder]',
    });
    const started = engine.start('p1', orchestration.id, 'tarea');
    expect(() => engine.start('p1', orchestration.id, 'otra')).toThrow(/a run is going on/);
    const stopped = await app().inject({
      method: 'POST',
      url: `/api/orchestration-runs/${started.id}/stop`,
    });
    expect(stopped.json()).toMatchObject({ status: 'stopped', error: 'Detenida desde la PWA.' });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(engine.getRun(started.id).steps[1]?.status).toBe('pending');
    expect(steps().map((s) => s.agent)).not.toContain('coder');
  });

  it('refuses a diagram whose agent was deleted after saving it, and projects not ready', () => {
    const orchestration = engine.create({
      name: 'R',
      description: '',
      source: 'flowchart TD\n reviewer',
    });
    const reviewer = agents.list().find((a) => a.name === 'reviewer');
    agents.remove(reviewer?.id ?? '');
    expect(() => engine.start('p1', orchestration.id, 'x')).toThrow(/reviewer/);
    db.prepare("UPDATE projects SET status = 'creating' WHERE id = 'p1'").run();
    expect(() => engine.start('p1', orchestration.id, 'x')).toThrow(/not ready/);
  });

  it('after a restart, a run that was running ends as failed', () => {
    const orchestration = engine.create({
      name: 'X',
      description: '',
      source: 'flowchart TD\n planner',
    });
    const { id } = sessions.create('p1');
    db.prepare(
      `INSERT INTO orchestration_runs (id, orchestration_id, project_id, session_id, name, source, task, status, steps)
       VALUES ('r1', ?, 'p1', ?, 'X', 'flowchart TD', 't', 'running', ?)`,
    ).run(
      orchestration.id,
      id,
      JSON.stringify([
        { id: 'planner', agent: 'planner', instruction: '', status: 'running', output: null },
      ]),
    );
    const again = createOrchestrationEngine({ db, sessions, agents });
    expect(again.getRun('r1')).toMatchObject({
      status: 'failed',
      error: 'El servidor se reinició mientras corría la orquestación.',
      steps: [{ status: 'failed' }],
    });
  });
});

describe('stepPrompt', () => {
  it('says what to do when the node has no instruction and nothing came before', () => {
    const text = stepPrompt(
      {
        name: 'N',
        task: 'T',
        steps: [{ id: 'a', agent: 'planner', instruction: '', status: 'pending', output: null }],
      },
      { id: 'a', agent: 'planner', instruction: '', status: 'pending', output: null },
      [],
    );
    expect(text).toContain('Haz tu parte de la tarea según tus instrucciones.');
    expect(text).not.toContain('pasos anteriores:');
    expect(text).toContain('No hagas push');
  });
});
