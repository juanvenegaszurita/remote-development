import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { agentDtoSchema, MAX_AGENTS } from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgentStore, type AgentStore } from '../src/agents/store.js';
import { TurnQueue } from '../src/agent/queue.js';
import { createRunner } from '../src/agent/runner.js';
import { createSessionService, type SessionService } from '../src/agent/sessions.js';
import { buildApp } from '../src/app.js';
import type { Database } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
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

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'devpod-agents-test-'));
  db = new BetterSqlite3(':memory:');
  db.pragma('foreign_keys = ON');
  migrate(db);
  agents = createAgentStore(db);
  sessions = createSessionService({
    db,
    paths: createProjectPaths(root),
    runner: createRunner({ command: [process.execPath, FAKE], env: { PATH: process.env['PATH'] } }),
    queue: new TurnQueue(),
    agents: () => agents.definitions(),
  });
  db.prepare(
    "INSERT INTO projects (id, slug, name, repo_url, status) VALUES ('p1', 'alpha', 'Alpha', 'u', 'ready')",
  ).run();
  mkdirSync(join(root, 'alpha'));
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const app = () => buildApp({ auth: openAccess, projects, agents });
const reviewer = {
  name: 'reviewer',
  description: 'Revisa el código antes de publicar',
  prompt: 'Eres un revisor exigente.',
  tools: ['Read', 'Grep'],
  model: 'sonnet',
};
const lastCall = () =>
  JSON.parse(readFileSync(join(root, 'alpha', '.fake-claude.json'), 'utf8')) as {
    argv: string[];
    prompt: string;
    agents: unknown;
  };

describe('/api/agents', () => {
  it('creates, lists, edits and deletes a global agent', async () => {
    const created = await app().inject({ method: 'POST', url: '/api/agents', payload: reviewer });
    expect(created.statusCode).toBe(201);
    const agent = agentDtoSchema.parse(created.json());
    expect(agent).toMatchObject({ name: 'reviewer', tools: ['Read', 'Grep'], model: 'sonnet' });

    const list = await app().inject({ method: 'GET', url: '/api/agents' });
    expect((list.json() as unknown[]).length).toBe(1);

    const edited = await app().inject({
      method: 'PATCH',
      url: `/api/agents/${agent.id}`,
      payload: { ...reviewer, name: 'otro', tools: null, model: 'inherit' },
    });
    expect(edited.statusCode).toBe(200);
    // The name never changes: orchestrations refer to it.
    expect(agentDtoSchema.parse(edited.json())).toMatchObject({
      name: 'reviewer',
      tools: null,
      model: 'inherit',
    });

    expect(
      (await app().inject({ method: 'DELETE', url: `/api/agents/${agent.id}` })).statusCode,
    ).toBe(204);
    expect(
      (await app().inject({ method: 'DELETE', url: `/api/agents/${agent.id}` })).statusCode,
    ).toBe(404);
  });

  it('validates the input and refuses duplicate names and too many agents', async () => {
    const bad = await app().inject({
      method: 'POST',
      url: '/api/agents',
      payload: { ...reviewer, name: 'Con Espacios' },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ error: 'invalid_input', field: 'name' });
    const badTool = await app().inject({
      method: 'POST',
      url: '/api/agents',
      payload: { ...reviewer, tools: ['Bash(rm -rf *)'] },
    });
    expect(badTool.statusCode).toBe(400);

    await app().inject({ method: 'POST', url: '/api/agents', payload: reviewer });
    const dup = await app().inject({ method: 'POST', url: '/api/agents', payload: reviewer });
    expect(dup.statusCode).toBe(409);
    expect(dup.json()).toMatchObject({ error: 'agent_exists' });

    for (let i = 1; i < MAX_AGENTS; i++) {
      agents.create({ ...reviewer, name: `agente-${i}`, model: 'inherit', tools: null });
    }
    const full = await app().inject({
      method: 'POST',
      url: '/api/agents',
      payload: { ...reviewer, name: 'uno-mas' },
    });
    expect(full.json()).toMatchObject({ error: 'too_many_agents' });
  });
});

describe('agents in the turns', () => {
  it('every turn gets the agents in the CLI format, from a file removed afterwards', async () => {
    agents.create({ ...reviewer, model: 'sonnet', tools: ['Read', 'Grep'] });
    agents.create({
      name: 'tester',
      description: 'Escribe tests',
      prompt: 'Escribe tests.',
      tools: null,
      model: 'inherit',
    });
    const { id } = sessions.create('p1');
    await sessions.send(id, 'hola').done;
    const call = lastCall();
    const at = call.argv.indexOf('--agents');
    expect(at).toBeGreaterThan(0);
    expect(call.argv).not.toContain('--agent');
    expect(call.agents).toEqual({
      reviewer: {
        description: 'Revisa el código antes de publicar',
        prompt: 'Eres un revisor exigente.',
        tools: ['Read', 'Grep'],
        model: 'sonnet',
      },
      tester: { description: 'Escribe tests', prompt: 'Escribe tests.' },
    });
    // The definitions never go in argv itself, and the file is gone after the turn.
    expect(call.argv.join(' ')).not.toContain('Eres un revisor');
    const dir = call.argv[at + 1]?.replace(/\/agents\.json$/, '') ?? '';
    expect(readdirSync(tmpdir())).not.toContain(dir.split('/').pop());
  });

  it('without agents, no --agents', async () => {
    const { id } = sessions.create('p1');
    await sessions.send(id, 'hola').done;
    expect(lastCall().argv).not.toContain('--agents');
  });

  it('a turn as an agent starts a new Claude session with --agent', async () => {
    agents.create({ ...reviewer, model: 'inherit', tools: null });
    const { id } = sessions.create('p1');
    await sessions.send(id, 'memo:uno').done;
    expect(sessions.get(id)?.claudeSessionId).not.toBeNull();
    const outcome = await sessions.send(id, 'revisa esto', { agent: 'reviewer' }).done;
    const call = lastCall();
    expect(call.argv).not.toContain('--resume');
    expect(call.argv.slice(call.argv.indexOf('--agent'), call.argv.indexOf('--agent') + 2)).toEqual(
      ['--agent', 'reviewer'],
    );
    expect(outcome.result?.result).toBe('agente reviewer: revisa esto');
  });

  it('a turn as an agent that no longer exists fails without running the CLI', async () => {
    const { id } = sessions.create('p1');
    const outcome = await sessions.send(id, 'revisa', { agent: 'fantasma' }).done;
    expect(outcome.status).toBe('failed');
    expect(outcome.error).toContain('fantasma');
  });
});
