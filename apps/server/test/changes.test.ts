import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { diffSummarySchema, fileDiffSchema } from '@devpod/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TurnQueue } from '../src/agent/queue.js';
import { buildApp } from '../src/app.js';
import type { Database } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import { createProjectChanges } from '../src/projects/changes.js';
import { createProjectPaths } from '../src/projects/paths.js';
import type { ProjectService } from '../src/projects/service.js';
import { openAccess } from './helpers/auth.js';

const projects: ProjectService = {
  list: () => [],
  get: () => undefined,
  create: () => Promise.reject(new Error('not used')),
  removeFailed: () => Promise.reject(new Error('not used')),
  purge: () => Promise.reject(new Error('not used')),
  remove: () => Promise.reject(new Error('not used')),
  update: () => Promise.reject(new Error('not used')),
  archive: () => {
    throw new Error('not used');
  },
};

let root: string;
let dir: string;
let db: Database;
let app: FastifyInstance;
let queue: TurnQueue;
let changed: string[];

export const gitIn = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      PATH: process.env['PATH'],
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@t',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@t',
    },
  }).trim();

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'devpod-changes-'));
  dir = join(root, 'tienda');
  mkdirSync(dir);
  gitIn(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.txt'), 'uno\n');
  gitIn(dir, 'add', '-A');
  gitIn(dir, 'commit', '-q', '-m', 'base');
  db = new BetterSqlite3(':memory:');
  db.pragma('foreign_keys = ON');
  migrate(db);
  db.prepare(
    "INSERT INTO projects (id, slug, name, repo_url, status, base_commit) VALUES ('p1', 'tienda', 'Tienda', 'u', 'ready', ?)",
  ).run(gitIn(dir, 'rev-parse', 'HEAD'));
  queue = new TurnQueue();
  changed = [];
  app = buildApp({
    auth: openAccess,
    projects,
    changes: createProjectChanges({
      db,
      paths: createProjectPaths(root),
      queue,
      onChanged: (projectId, diff) => changed.push(`${projectId}:${diff.files.length}`),
    }),
  });
});

afterEach(async () => {
  await app.close();
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const get = (url: string) => app.inject({ method: 'GET', url });

describe('GET /api/projects/:id/diff', () => {
  it('returns the summary and each file patch', async () => {
    writeFileSync(join(dir, 'a.txt'), 'uno\ndos\n');
    writeFileSync(join(dir, 'b.txt'), 'nuevo\n');
    const summary = diffSummarySchema.parse((await get('/api/projects/p1/diff')).json());
    expect(summary.files.map((f) => [f.path, f.additions, f.deletions])).toEqual([
      ['a.txt', 1, 0],
      ['b.txt', 1, 0],
    ]);
    const file = await get('/api/projects/p1/diff/file?path=a.txt');
    expect(file.statusCode).toBe(200);
    expect(fileDiffSchema.parse(file.json()).patch).toContain('+dos');
  });

  it('rejects paths outside the project, files without changes and bad states', async () => {
    expect((await get('/api/projects/p1/diff/file?path=../x')).json()).toMatchObject({
      error: 'invalid_path',
    });
    expect((await get('/api/projects/p1/diff/file?path=%2Fetc%2Fpasswd')).statusCode).toBe(400);
    expect((await get('/api/projects/p1/diff/file')).statusCode).toBe(400);
    expect((await get('/api/projects/p1/diff/file?path=a.txt')).statusCode).toBe(404);
    expect((await get('/api/projects/nope/diff')).statusCode).toBe(404);

    db.prepare("UPDATE projects SET base_commit = ? WHERE id = 'p1'").run('f'.repeat(40));
    expect((await get('/api/projects/p1/diff')).json()).toMatchObject({ error: 'base_missing' });
    db.prepare("UPDATE projects SET status = 'creating' WHERE id = 'p1'").run();
    expect((await get('/api/projects/p1/diff')).statusCode).toBe(409);
  });
});

describe('concurrent reads', () => {
  it('several file diffs at once all answer (they wait for each other, not for a turn)', async () => {
    for (const name of ['x.txt', 'y.txt', 'z.txt']) writeFileSync(join(dir, name), `${name}\n`);
    const results = await Promise.all([
      get('/api/projects/p1/diff'),
      ...['x.txt', 'y.txt', 'z.txt'].map((n) => get(`/api/projects/p1/diff/file?path=${n}`)),
      get('/api/projects/p1/diff'),
    ]);
    expect(results.map((r) => r.statusCode)).toEqual([200, 200, 200, 200, 200]);
  });
});

describe('POST /api/projects/:id/discard', () => {
  const discard = (version: unknown) =>
    app.inject({ method: 'POST', url: '/api/projects/p1/discard', payload: { version } });

  it('puts the folder back to the last publish, keeping ignored files', async () => {
    // As bootstrap leaves it: the graph is excluded per clone, not by .gitignore.
    writeFileSync(join(dir, '.git', 'info', 'exclude'), 'graphify-out/\n');
    writeFileSync(join(dir, 'claude.txt'), 'commit de Claude\n');
    gitIn(dir, 'add', 'claude.txt');
    gitIn(dir, 'commit', '-q', '-m', 'commit de Claude');
    writeFileSync(join(dir, 'a.txt'), 'editado\n');
    mkdirSync(join(dir, 'nueva', 'carpeta'), { recursive: true });
    writeFileSync(join(dir, 'nueva', 'carpeta', 'x.ts'), 'x\n');
    mkdirSync(join(dir, 'graphify-out'));
    writeFileSync(join(dir, 'graphify-out', 'graph.json'), '{}');

    const before = diffSummarySchema.parse((await get('/api/projects/p1/diff')).json());
    expect(before.files.map((f) => f.path)).toEqual(['a.txt', 'claude.txt', 'nueva/carpeta/x.ts']);
    const res = await discard(before.version);
    expect(res.statusCode).toBe(200);
    expect(diffSummarySchema.parse(res.json()).files).toEqual([]);
    expect(gitIn(dir, 'status', '--porcelain')).toBe('');
    expect(gitIn(dir, 'log', '--format=%s')).toBe('base');
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('uno\n');
    expect(existsSync(join(dir, 'nueva'))).toBe(false);
    expect(existsSync(join(dir, 'graphify-out', 'graph.json'))).toBe(true);
    expect(changed).toEqual(['p1:0']);
  });

  it('refuses when the changes are not the reviewed ones', async () => {
    writeFileSync(join(dir, 'a.txt'), 'uno\ndos\n');
    const reviewed = diffSummarySchema.parse((await get('/api/projects/p1/diff')).json());
    // Same line counts, different content, a moment later.
    writeFileSync(join(dir, 'a.txt'), 'uno\nDOS!\n');
    const res = await discard(reviewed.version);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'changed_since_review' });
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('uno\nDOS!\n');
    expect((await discard('')).statusCode).toBe(400);
  });

  it('never touches the folder while a turn runs; the diff comes from the last measure', async () => {
    writeFileSync(join(dir, 'a.txt'), 'uno\ndos\n');
    const reviewed = diffSummarySchema.parse((await get('/api/projects/p1/diff')).json());
    let finish: () => void = () => undefined;
    const turn = queue.enqueue(
      'p1',
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    writeFileSync(join(dir, 'b.txt'), 'Claude escribe\n');
    const during = await get('/api/projects/p1/diff');
    expect(diffSummarySchema.parse(during.json()).version).toBe(reviewed.version);
    expect((await discard(reviewed.version)).json()).toMatchObject({ error: 'project_busy' });
    expect((await get('/api/projects/p1/diff/file?path=a.txt')).statusCode).toBe(409);
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('uno\ndos\n');
    finish();
    await turn.promise;
    const after = diffSummarySchema.parse((await get('/api/projects/p1/diff')).json());
    expect(after.files.map((f) => f.path)).toEqual(['a.txt', 'b.txt']);
  });
});
