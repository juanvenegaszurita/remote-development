import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { serverMessageSchema, workflowRunDtoSchema, type WorkflowRunDto } from '@devpod/shared';
import { buildApp } from '../src/app.js';
import type { ProjectService } from '../src/projects/service.js';
import { openAccess } from './helpers/auth.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TurnQueue } from '../src/agent/queue.js';
import type { Runner, TurnOutcome } from '../src/agent/runner.js';
import { createSessionService, type SessionService } from '../src/agent/sessions.js';
import type { Database } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import { createProjectPaths } from '../src/projects/paths.js';
import {
  createWorkflowEngine,
  featureNameOf,
  parseTasks,
  WorkflowError,
  type WorkflowEngine,
} from '../src/workflows/engine.js';
import { availableCommands, loadWorkflowPhases, WORKFLOW_FILE } from '../src/workflows/config.js';
import { SPECKIT_PHASES, type SpecKitRunner } from '../src/workflows/speckit.js';

const author = { name: 'DevPod Test', email: 'devpod@test' };

let root: string;
let db: Database;
let sessions: SessionService;
let engine: WorkflowEngine;
let prompts: string[];
let specifyRuns: number;
let updates: WorkflowRunDto[];
/** What "Claude" does with each prompt; returns the turn status. */
let behave: (prompt: string, dir: string) => TurnOutcome['status'];

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();

const write = (dir: string, path: string, content: string): void => {
  mkdirSync(join(dir, path, '..'), { recursive: true });
  writeFileSync(join(dir, path), content);
};

const TASKS = `# Tasks

## Phase 1
- [ ] T001 Create the model in src/model.ts
- [ ] T002 [P] Add the endpoint in src/api.ts
- [ ] T003 Write tests
`;

/** Spec Kit's skills as a test double: the files each phase leaves. */
function speckitClaude(prompt: string, dir: string): TurnOutcome['status'] {
  const feature = 'specs/001-health-endpoint';
  if (prompt.startsWith('/speckit-constitution')) {
    write(dir, '.specify/memory/constitution.md', '# Constitution\n');
  } else if (prompt.startsWith('/speckit-specify')) {
    write(dir, `${feature}/spec.md`, `# Spec\n\n${prompt}\n`);
    write(dir, '.specify/feature.json', JSON.stringify({ feature_directory: feature }));
  } else if (prompt.startsWith('/speckit-plan')) {
    write(dir, `${feature}/plan.md`, '# Plan\n');
  } else if (prompt.startsWith('/speckit-tasks')) {
    write(dir, `${feature}/tasks.md`, TASKS);
  } else if (prompt.startsWith('/speckit-implement')) {
    const task = /task (T\d+)/.exec(prompt)?.[1];
    if (task) {
      const path = join(dir, feature, 'tasks.md');
      writeFileSync(path, readFileSync(path, 'utf8').replace(`- [ ] ${task}`, `- [x] ${task}`));
      write(dir, `src/${task}.ts`, `export const ${task} = 1;\n`);
    }
  } else if (prompt.startsWith('Revise ')) {
    write(dir, `${feature}/spec.md`, '# Spec revisada\n');
  }
  return 'completed';
}

function fakeRunner(): Runner {
  return {
    runTurn({ projectDir, prompt }) {
      prompts.push(prompt);
      const done = new Promise<TurnOutcome>((resolve) => {
        setTimeout(() => {
          const status = behave(prompt, projectDir);
          resolve({
            status,
            exitCode: status === 'completed' ? 0 : 1,
            signal: null,
            claudeSessionId: null,
            result: null,
            stderr: '',
            warnings: [],
            ...(status === 'failed' ? { error: 'se cayó' } : {}),
          });
        }, 5);
      });
      return { done, stop: () => undefined };
    },
  };
}

const fakeSpecify: SpecKitRunner = async (_args, cwd) => {
  specifyRuns += 1;
  write(cwd, '.specify/templates/spec-template.md', '# Spec\n');
  write(cwd, '.specify/.gitignore', 'feature.json\n');
  write(cwd, '.claude/skills/speckit-specify/SKILL.md', '# specify\n');
};

function addProject(id: string, slug: string, mode: 'chat' | 'spec' = 'spec'): string {
  const dir = join(root, slug);
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  write(dir, 'README.md', '# x\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'init');
  db.prepare(
    `INSERT INTO projects (id, slug, name, repo_url, status, workflow_mode)
     VALUES (?, ?, ?, 'u', 'ready', ?)`,
  ).run(id, slug, slug, mode);
  return dir;
}

function makeEngine(): WorkflowEngine {
  return createWorkflowEngine({
    db,
    paths: createProjectPaths(root),
    sessions,
    author,
    specify: fakeSpecify,
    onUpdate: (_projectId, run) => updates.push(run),
  });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'devpod-workflows-'));
  db = new BetterSqlite3(':memory:');
  db.pragma('foreign_keys = ON');
  migrate(db);
  prompts = [];
  specifyRuns = 0;
  updates = [];
  behave = speckitClaude;
  sessions = createSessionService({
    db,
    paths: createProjectPaths(root),
    runner: fakeRunner(),
    queue: new TurnQueue(),
  });
  engine = makeEngine();
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

/** Waits until the run leaves `running`. */
async function settled(id: string): Promise<WorkflowRunDto> {
  for (let i = 0; i < 400; i++) {
    const run = await engine.get(id);
    if (run && run.status !== 'running') return workflowRunDtoSchema.parse(run);
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('still running');
}

const DESCRIPTION = 'Agregar un endpoint /health\ncon el estado de la base';

describe('parseTasks', () => {
  it('reads Spec Kit task lines, done or not', () => {
    expect(parseTasks(`${TASKS}- [X] T004: Done one\n* [ ] T005 star\n- [ ] no id\n`)).toEqual([
      { id: 'T001', done: false, text: 'Create the model in src/model.ts' },
      { id: 'T002', done: false, text: '[P] Add the endpoint in src/api.ts' },
      { id: 'T003', done: false, text: 'Write tests' },
      { id: 'T004', done: true, text: 'Done one' },
      { id: 'T005', done: false, text: 'star' },
    ]);
  });

  it('names the feature after the first line', () => {
    expect(featureNameOf(DESCRIPTION)).toBe('Agregar un endpoint /health');
    expect(featureNameOf('x'.repeat(100))).toHaveLength(80);
  });
});

describe('workflow engine', () => {
  it('only starts in Spec-Driven projects', async () => {
    addProject('chat', 'chatty', 'chat');
    await expect(engine.start('chat', DESCRIPTION)).rejects.toMatchObject({
      code: 'not_spec_project',
    });
    await expect(engine.start('nope', DESCRIPTION)).rejects.toMatchObject({
      code: 'project_not_found',
    });
  });

  it('walks a feature from the constitution to the last task with approval gates', async () => {
    const dir = addProject('p1', 'alpha');
    let run = await engine.start('p1', DESCRIPTION);
    expect(run).toMatchObject({ phase: 'constitution', status: 'running' });
    expect(run.sessionId).not.toBeNull();

    // Spec Kit is installed (and committed) before the first phase.
    run = await settled(run.id);
    expect(specifyRuns).toBe(1);
    expect(git(dir, 'log', '--format=%s')).toContain('chore: set up Spec Kit for Claude Code');
    expect(run).toMatchObject({ phase: 'constitution', status: 'awaiting_approval' });
    expect((await engine.artifact(run.id)).content).toBe('# Constitution\n');

    // Nothing runs until approval.
    await expect(engine.run(run.id)).rejects.toMatchObject({ code: 'invalid_state' });
    run = await engine.approve(run.id);
    expect(run).toMatchObject({ phase: 'specify', status: 'running', passed: ['constitution'] });
    run = await settled(run.id);
    expect(prompts.at(-1)).toBe(`/speckit-specify ${DESCRIPTION}`);
    expect(run).toMatchObject({
      status: 'awaiting_approval',
      featureDir: 'specs/001-health-endpoint',
      branch: '001-health-endpoint',
    });
    expect(await engine.artifact(run.id)).toMatchObject({
      path: 'specs/001-health-endpoint/spec.md',
      truncated: false,
    });

    // Revise edits the file, never runs /speckit-specify again.
    run = await engine.revise(run.id, 'Que responda en JSON');
    run = await settled(run.id);
    expect(prompts.at(-1)).toMatch(/^Revise specs\/001-health-endpoint\/spec\.md/);
    expect(prompts.at(-1)).toContain('Que responda en JSON');
    expect((await engine.artifact(run.id)).content).toBe('# Spec revisada\n');

    // Clarify is optional: it waits; skipping it launches the plan.
    run = await engine.approve(run.id);
    expect(run).toMatchObject({ phase: 'clarify', status: 'pending' });
    run = await settled((await engine.approve(run.id, { skip: true })).id);
    expect(run).toMatchObject({ phase: 'plan', status: 'awaiting_approval' });
    run = await settled((await engine.approve(run.id)).id);
    expect(run).toMatchObject({ phase: 'tasks', status: 'awaiting_approval' });
    run = await engine.approve(run.id);
    expect(run).toMatchObject({ phase: 'analyze', status: 'pending' });
    run = await engine.approve(run.id, { skip: true });
    expect(run).toMatchObject({ phase: 'implement', status: 'pending' });
    expect(run.tasks?.map((t) => t.id)).toEqual(['T001', 'T002', 'T003']);

    // One task alone, then the rest one by one: a commit per task.
    run = await settled((await engine.run(run.id, { taskId: 'T002' })).id);
    expect(run.status).toBe('awaiting_approval');
    expect(run.tasks?.find((t) => t.id === 'T002')?.done).toBe(true);
    run = await engine.run(run.id);
    expect(run).toMatchObject({ currentTask: 'T001', runAll: true });
    run = await settled(run.id);
    expect(run.tasks?.every((t) => t.done)).toBe(true);
    expect(prompts.filter((p) => p.startsWith('/speckit-implement'))).toHaveLength(3);
    expect(git(dir, 'log', '-3', '--format=%s').split('\n')).toEqual([
      'feat(001-health-endpoint): T003 Write tests',
      'feat(001-health-endpoint): T001 Create the model in src/model.ts',
      'feat(001-health-endpoint): T002 [P] Add the endpoint in src/api.ts',
    ]);
    expect(git(dir, 'status', '--porcelain')).toBe('');
    // Every phase with a file left its own commit, before the tasks.
    expect(git(dir, 'log', '--format=%s').split('\n').slice(3)).toEqual([
      'docs(001-health-endpoint): tasks',
      'docs(001-health-endpoint): plan',
      'docs(001-health-endpoint): revise specify',
      'docs(001-health-endpoint): specify',
      'docs(spec): constitution',
      'chore: set up Spec Kit for Claude Code',
      'init',
    ]);
    await expect(engine.run(run.id)).rejects.toMatchObject({ code: 'no_pending_tasks' });

    run = await engine.approve(run.id);
    expect(run).toMatchObject({ phase: 'converge', status: 'pending' });
    run = await engine.approve(run.id, { skip: true });
    expect(run.status).toBe('approved');
    expect(run.passed).toEqual([
      'constitution',
      'specify',
      'clarify',
      'plan',
      'tasks',
      'analyze',
      'implement',
      'converge',
    ]);
    expect(updates.length).toBeGreaterThan(10);

    // The next feature skips the constitution (once per project).
    const second = await engine.start('p1', 'Otra feature con su descripción');
    expect(second.phase).toBe('specify');
    await settled(second.id);
    expect(specifyRuns).toBe(1);
  });

  it('one feature at a time per project; removing frees it', async () => {
    addProject('p1', 'alpha');
    const first = await settled((await engine.start('p1', DESCRIPTION)).id);
    await expect(engine.start('p1', DESCRIPTION)).rejects.toMatchObject({
      code: 'workflow_active',
    });
    engine.remove(first.id);
    expect(await engine.get(first.id)).toBeUndefined();
    const again = await engine.start('p1', DESCRIPTION);
    expect(again.status).toBe('running');
    await settled(again.id);
  });

  it('a failed phase can run again', async () => {
    addProject('p1', 'alpha');
    behave = () => 'failed';
    let run = await settled((await engine.start('p1', DESCRIPTION)).id);
    expect(run).toMatchObject({ status: 'failed', error: 'se cayó' });
    await expect(engine.approve(run.id)).rejects.toMatchObject({ code: 'invalid_state' });
    await expect(engine.approve(run.id, { skip: true })).rejects.toMatchObject({
      code: 'phase_not_optional',
    });
    behave = speckitClaude;
    run = await settled((await engine.run(run.id)).id);
    expect(run).toMatchObject({ status: 'awaiting_approval', error: null });
  });

  it('fails the specification when Spec Kit leaves no feature folder', async () => {
    addProject('p1', 'alpha');
    let run = await settled((await engine.start('p1', DESCRIPTION)).id);
    behave = () => 'completed';
    run = await settled((await engine.approve(run.id)).id);
    expect(run).toMatchObject({ phase: 'specify', status: 'failed' });
    expect(run.error).toMatch(/carpeta de la feature/);
  });

  it('refuses a feature folder outside specs/', async () => {
    addProject('p1', 'alpha');
    let run = await settled((await engine.start('p1', DESCRIPTION)).id);
    behave = (_prompt, dir) => {
      write(dir, '.specify/feature.json', JSON.stringify({ feature_directory: '../beta' }));
      return 'completed';
    };
    run = await settled((await engine.approve(run.id)).id);
    expect(run).toMatchObject({ status: 'failed', featureDir: null });
  });

  it('points Spec Kit at the run’s feature before each phase', async () => {
    const dir = addProject('p1', 'alpha');
    let run = await settled((await engine.start('p1', DESCRIPTION)).id);
    run = await settled((await engine.approve(run.id)).id);
    // Another feature moved the pointer meanwhile.
    write(dir, '.specify/feature.json', JSON.stringify({ feature_directory: 'specs/002-other' }));
    let seen = '';
    behave = (prompt, d) => {
      seen = readFileSync(join(d, '.specify/feature.json'), 'utf8');
      return speckitClaude(prompt, d);
    };
    await settled((await engine.approve(run.id, {})).id);
    run = (await engine.get(run.id)) as WorkflowRunDto;
    await settled((await engine.approve(run.id, { skip: true })).id);
    expect(JSON.parse(seen)).toEqual({ feature_directory: 'specs/001-health-endpoint' });
  });

  it('a phase left running by a restart is marked failed', async () => {
    addProject('p1', 'alpha');
    const run = await engine.start('p1', DESCRIPTION);
    await settled(run.id);
    db.prepare("UPDATE workflow_runs SET status = 'running' WHERE id = ?").run(run.id);
    engine = makeEngine();
    expect(await engine.get(run.id)).toMatchObject({ status: 'failed' });
  });

  it('a Spec Kit install failure fails the phase without running Claude', async () => {
    addProject('p1', 'alpha');
    engine = createWorkflowEngine({
      db,
      paths: createProjectPaths(root),
      sessions,
      author,
      specify: async () => {
        throw new Error('specify: not found');
      },
    });
    const run = await settled((await engine.start('p1', DESCRIPTION)).id);
    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/Spec Kit/);
    expect(prompts).toEqual([]);
  });

  it('artifacts are read only inside the project', async () => {
    const dir = addProject('p1', 'alpha');
    let run = await settled((await engine.start('p1', DESCRIPTION)).id);
    run = await settled((await engine.approve(run.id)).id);
    // A symlink planted as the spec points outside: paths.ts refuses it.
    rmSync(join(dir, 'specs/001-health-endpoint/spec.md'));
    execFileSync('ln', ['-s', '/etc/hostname', join(dir, 'specs/001-health-endpoint/spec.md')]);
    await expect(engine.artifact(run.id)).rejects.toThrow();
    await expect(engine.artifact(run.id, 'analyze')).rejects.toMatchObject({
      code: 'no_artifact',
    });
    expect(existsSync(join(dir, '.specify'))).toBe(true);
    expect(WorkflowError).toBeDefined();
  });
});

describe('devpod.workflow.json', () => {
  const resolveIn = (slug: string) => (p: string) =>
    createProjectPaths(root).resolveInProject(slug, p);

  it('without the file, Spec Kit’s phases', async () => {
    addProject('p1', 'alpha');
    expect(await loadWorkflowPhases(resolveIn('alpha'))).toEqual({
      phases: SPECKIT_PHASES,
      usesSpecKit: true,
    });
  });

  it('a project flow with its own commands runs them and skips Spec Kit', async () => {
    const dir = addProject('p1', 'alpha');
    write(
      dir,
      WORKFLOW_FILE,
      JSON.stringify({
        phases: [
          {
            id: 'design',
            name: 'Diseño',
            prompt: '/disenar {description}',
            artifact: 'docs/design.md',
          },
          { id: 'build', name: 'Construir', prompt: '/construir' },
        ],
      }),
    );
    // Missing commands are refused when the feature starts.
    await expect(engine.start('p1', DESCRIPTION)).rejects.toMatchObject({
      code: 'invalid_config',
      message: expect.stringMatching(/\/disenar, que no está/),
    });
    write(dir, '.claude/commands/disenar.md', 'Diseña: $ARGUMENTS\n');
    write(dir, '.claude/skills/construir/SKILL.md', '# construir\n');
    const loaded = await loadWorkflowPhases(resolveIn('alpha'));
    expect(loaded.usesSpecKit).toBe(false);
    expect(loaded.phases[0]).toMatchObject({ optional: false, once: false, tasks: null });

    behave = (prompt, d) => {
      if (prompt.startsWith('/disenar')) write(d, 'docs/design.md', '# Diseño\n');
      return 'completed';
    };
    let run = await settled((await engine.start('p1', DESCRIPTION)).id);
    expect(prompts).toEqual([`/disenar ${DESCRIPTION}`]);
    expect(specifyRuns).toBe(0);
    expect((await engine.artifact(run.id)).content).toBe('# Diseño\n');
    run = await settled((await engine.approve(run.id)).id);
    expect(prompts.at(-1)).toBe('/construir');
    run = await engine.approve(run.id);
    expect(run.status).toBe('approved');
  });

  it.each([
    ['not json', '{', /no es JSON/],
    [
      'no command',
      JSON.stringify({ phases: [{ id: 'a', name: 'A', prompt: 'hola' }] }),
      /phases\.0\.prompt/,
    ],
    [
      'repeated ids',
      JSON.stringify({
        phases: [
          { id: 'a', name: 'A', prompt: '/a' },
          { id: 'a', name: 'B', prompt: '/b' },
        ],
      }),
      /mismo id/,
    ],
    [
      'task prompt without {task}',
      JSON.stringify({
        phases: [{ id: 'a', name: 'A', prompt: '/a', tasks: { prompt: '/a', file: 't.md' } }],
      }),
      /task/,
    ],
    [
      'absolute artifact',
      JSON.stringify({ phases: [{ id: 'a', name: 'A', prompt: '/a', artifact: '/etc/passwd' }] }),
      /artifact/,
    ],
  ])('refuses an invalid file (%s) when the feature starts', async (_name, content, message) => {
    const dir = addProject('p1', 'alpha');
    write(dir, WORKFLOW_FILE, content);
    const error = await engine.start('p1', DESCRIPTION).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'invalid_config' });
    expect((error as Error).message).toMatch(message);
    expect(prompts).toEqual([]);
  });

  it('finds commands in subfolders, skills, and the pod user’s ~/.claude', async () => {
    const dir = addProject('p1', 'alpha');
    write(dir, '.claude/commands/front/componente.md', 'x');
    write(dir, '.claude/skills/revisar/SKILL.md', 'x');
    write(dir, '.claude/skills/sin-skill/README.md', 'x');
    const home = join(root, 'home');
    write(home, '.claude/commands/global.md', 'x');
    const names = await availableCommands(resolveIn('alpha'), home);
    expect([...names].sort()).toEqual(['componente', 'front:componente', 'global', 'revisar']);
  });

  it('refuses a workflow file that is a symlink out of the project', async () => {
    const dir = addProject('p1', 'alpha');
    const outside = join(root, 'outside.json');
    writeFileSync(outside, JSON.stringify({ phases: [{ id: 'a', name: 'A', prompt: '/a' }] }));
    execFileSync('ln', ['-s', outside, join(dir, WORKFLOW_FILE)]);
    await expect(engine.start('p1', DESCRIPTION)).rejects.toMatchObject({
      code: 'invalid_config',
      message: 'No se pudo leer devpod.workflow.json',
    });
  });
});

describe('workflow routes', () => {
  const projects = {} as ProjectService;
  const api = () => buildApp({ auth: openAccess, projects, workflows: engine });

  it('start, read, approve, revise and the artifact of a phase', async () => {
    addProject('p1', 'alpha');
    const app = api();
    const bad = await app.inject({
      method: 'POST',
      url: '/api/projects/p1/workflows',
      payload: { description: 'corta' },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().message).toMatch(/10 caracteres/);

    const started = await app.inject({
      method: 'POST',
      url: '/api/projects/p1/workflows',
      payload: { description: DESCRIPTION },
    });
    expect(started.statusCode).toBe(201);
    const run = workflowRunDtoSchema.parse(started.json());
    const again = await app.inject({
      method: 'POST',
      url: '/api/projects/p1/workflows',
      payload: { description: DESCRIPTION },
    });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ error: 'workflow_active' });

    await settled(run.id);
    const list = await app.inject({ method: 'GET', url: '/api/projects/p1/workflows' });
    expect(list.json()).toHaveLength(1);
    const current = await app.inject({
      method: 'GET',
      url: `/api/workflows/${run.id}/artifacts/current`,
    });
    expect(current.json()).toMatchObject({ phase: 'constitution', content: '# Constitution\n' });
    expect(
      (await app.inject({ method: 'GET', url: `/api/workflows/${run.id}/artifacts/..%2Fx` }))
        .statusCode,
    ).toBe(400);
    expect(
      (await app.inject({ method: 'GET', url: `/api/workflows/${run.id}/artifacts/plan` })).json(),
    ).toMatchObject({
      error: 'artifact_missing',
    });

    const approved = await app.inject({
      method: 'POST',
      url: `/api/workflows/${run.id}/approve`,
      payload: {},
    });
    expect(approved.json()).toMatchObject({ phase: 'specify', status: 'running' });
    const busy = await app.inject({
      method: 'POST',
      url: `/api/workflows/${run.id}/revise`,
      payload: { comments: 'x' },
    });
    expect(busy.json()).toMatchObject({ error: 'workflow_running' });
    expect(
      (await app.inject({ method: 'DELETE', url: `/api/workflows/${run.id}` })).statusCode,
    ).toBe(409);
    await settled(run.id);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/workflows/${run.id}/revise`,
          payload: { comments: '' },
        })
      ).statusCode,
    ).toBe(400);
    const skip = await app.inject({
      method: 'POST',
      url: `/api/workflows/${run.id}/approve`,
      payload: { skip: true },
    });
    expect(skip.json()).toMatchObject({ error: 'phase_not_optional' });
    const task = await app.inject({
      method: 'POST',
      url: `/api/workflows/${run.id}/run`,
      payload: { taskId: 'nope' },
    });
    expect(task.statusCode).toBe(400);

    expect((await app.inject({ method: 'GET', url: '/api/workflows/nope' })).statusCode).toBe(404);
    expect(
      (await app.inject({ method: 'DELETE', url: `/api/workflows/${run.id}` })).statusCode,
    ).toBe(204);
    expect((await app.inject({ method: 'GET', url: `/api/workflows/${run.id}` })).statusCode).toBe(
      404,
    );
  });

  it('says why a workflow file is invalid, and when the project is chat-only', async () => {
    const dir = addProject('p1', 'alpha');
    addProject('p2', 'beta', 'chat');
    write(dir, WORKFLOW_FILE, '{');
    const app = api();
    const res = await app.inject({
      method: 'POST',
      url: '/api/projects/p1/workflows',
      payload: { description: DESCRIPTION },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().message).toMatch(/devpod\.workflow\.json no es JSON/);
    const chat = await app.inject({
      method: 'POST',
      url: '/api/projects/p2/workflows',
      payload: { description: DESCRIPTION },
    });
    expect(chat.json()).toMatchObject({ error: 'not_spec_project' });
  });

  it('workflow updates are valid socket frames', async () => {
    addProject('p1', 'alpha');
    await settled((await engine.start('p1', DESCRIPTION)).id);
    const last = updates.at(-1);
    expect(
      serverMessageSchema.safeParse({ type: 'workflow_updated', workflow: last }).success,
    ).toBe(true);
  });
});

describe('Spec-Driven in a workspace (F5-06)', () => {
  it('commits each task in every repo it changed, with the same message', async () => {
    const dir = addProject('p1', 'tienda');
    // An extra repo in its folder, excluded from the principal's git (as F5-03 leaves it).
    const web = join(dir, 'web');
    mkdirSync(web);
    git(web, 'init', '-q', '-b', 'main');
    write(web, 'src/app.ts', 'export const web = 1;\n');
    git(web, 'add', '-A');
    git(web, 'commit', '-q', '-m', 'init web');
    writeFileSync(join(dir, '.git', 'info', 'exclude'), '/web/\n');
    db.prepare(
      `INSERT INTO project_repos (id, project_id, slug, role, repo_url, status)
       VALUES ('r2', 'p1', 'web', 'frontend', 'u', 'ready')`,
    ).run();
    // T001 changes the API, T002 the web, T003 both.
    behave = (prompt, projectDir) => {
      const status = speckitClaude(prompt, projectDir);
      const task = /task (T\d+)/.exec(prompt)?.[1];
      if (task === 'T001') rmSync(join(projectDir, 'src', 'T001.ts'));
      if (task === 'T002' || task === 'T003') write(projectDir, `web/src/${task}.ts`, 'x\n');
      if (task === 'T002') rmSync(join(projectDir, 'src', 'T002.ts'));
      if (task === 'T001') write(projectDir, 'src/api.ts', 'export const api = 1;\n');
      return status;
    };

    let run = await settled((await engine.start('p1', DESCRIPTION)).id);
    for (const phase of ['constitution', 'specify', 'clarify', 'plan', 'tasks', 'analyze']) {
      expect(run.phase).toBe(phase);
      const optional = phase === 'clarify' || phase === 'analyze';
      run = await engine.approve(run.id, optional ? { skip: true } : {});
      if (run.status === 'running') run = await settled(run.id);
      if (optional && run.status === 'pending' && run.phase !== 'implement') {
        run = await settled((await engine.run(run.id)).id);
      }
    }
    expect(run.phase).toBe('implement');
    run = await settled((await engine.run(run.id)).id);
    expect(run.tasks?.every((t) => t.done)).toBe(true);

    const subjects = (cwd: string) => git(cwd, 'log', '--format=%s').split('\n');
    const principal = subjects(dir);
    const webLog = subjects(web);
    const commitOf = (id: string) => principal.find((s) => s.includes(` ${id} `));
    // The phases' artifacts are in the principal only.
    expect(principal).toContain('docs(001-health-endpoint): plan');
    expect(webLog.some((s) => s.startsWith('docs('))).toBe(false);
    // Each task: a commit in each repo it changed, with the same message.
    expect(commitOf('T001')).toBeDefined();
    expect(webLog.find((s) => s.includes(' T001 '))).toBeUndefined();
    expect(webLog.find((s) => s.includes(' T002 '))).toBe(
      'feat(001-health-endpoint): T002 [P] Add the endpoint in src/api.ts',
    );
    // T002 also marked tasks.md in the principal: that commit is there too.
    expect(commitOf('T002')).toBe(webLog.find((s) => s.includes(' T002 ')));
    expect(webLog.find((s) => s.includes(' T003 '))).toBe(commitOf('T003'));
    // Nothing of web entered the principal's history; both folders are clean.
    expect(git(dir, 'log', '--name-only', '--format=')).not.toContain('web/');
    expect(git(dir, 'status', '--porcelain')).toBe('');
    expect(git(web, 'status', '--porcelain')).toBe('');
  });
});
