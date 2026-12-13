import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { diffSummarySchema, fileDiffSchema } from '@devpod/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
};

let root: string;
let dir: string;
let db: Database;
let app: FastifyInstance;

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
  app = buildApp({
    auth: openAccess,
    projects,
    changes: createProjectChanges({ db, paths: createProjectPaths(root) }),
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
