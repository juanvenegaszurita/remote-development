import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Database } from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TurnQueue } from '../src/agent/queue.js';
import { buildApp } from '../src/app.js';
import { openDatabase } from '../src/db/index.js';
import { createProjectFiles } from '../src/projects/files.js';
import { createProjectPaths } from '../src/projects/paths.js';
import { openAccess } from './helpers/auth.js';

let base: string;
let demo: string;
let db: Database;
let app: FastifyInstance;
let queue: TurnQueue;
let changed: string[];

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'devpod-manage-'));
  demo = join(base, 'projects', 'demo');
  mkdirSync(join(demo, 'src', 'lib'), { recursive: true });
  mkdirSync(join(demo, 'api'));
  mkdirSync(join(demo, 'specs'));
  mkdirSync(join(demo, '.git'));
  mkdirSync(join(base, 'projects', 'other'));
  writeFileSync(join(base, 'secret.txt'), 'SECRET');
  writeFileSync(join(base, 'projects', 'other', 'a.txt'), 'OTHER');
  writeFileSync(join(demo, '.git', 'config'), 'GIT');
  writeFileSync(join(demo, 'a.ts'), 'const a = 1;\n');
  writeFileSync(join(demo, 'src', 'lib', 'x.ts'), 'x');
  writeFileSync(join(demo, 'api', 'main.py'), 'print(1)');
  db = openDatabase(join(base, 'db.sqlite'));
  db.prepare(
    'INSERT INTO projects (id, slug, name, repo_url, status, principal_folder) VALUES (?, ?, ?, ?, ?, ?)',
  ).run('p1', 'demo', 'Demo', 'https://github.com/acme/demo', 'ready', 'web');
  db.prepare(
    'INSERT INTO project_repos (id, project_id, slug, repo_url, status) VALUES (?, ?, ?, ?, ?)',
  ).run('r1', 'p1', 'api', 'https://github.com/acme/api', 'ready');
  db.prepare(
    'INSERT INTO project_repos (id, project_id, slug, repo_url, status) VALUES (?, ?, ?, ?, ?)',
  ).run('r2', 'p1', 'gone', 'https://github.com/acme/gone', 'removed');
  queue = new TurnQueue();
  changed = [];
  app = buildApp({
    auth: openAccess,
    projects: {} as never,
    files: createProjectFiles({
      db,
      paths: createProjectPaths(join(base, 'projects')),
      queue,
      onWritten: (id) => changed.push(id),
    }),
  });
});

afterEach(async () => {
  await app.close();
  db.close();
  rmSync(base, { recursive: true, force: true });
});

const create = (path: string, type: 'file' | 'dir' = 'file', id = 'p1') =>
  app.inject({ method: 'POST', url: `/api/projects/${id}/files`, payload: { path, type } });
const move = (path: string, to: string) =>
  app.inject({ method: 'PATCH', url: '/api/projects/p1/files', payload: { path, to } });
const remove = (path: string) =>
  app.inject({ method: 'DELETE', url: '/api/projects/p1/files', query: { path } });
const code = (response: { json: () => { error?: string } }) => response.json().error;

describe('creating (F28)', () => {
  it('makes an empty file, and tells the changes to refresh', async () => {
    const response = await create('src/nuevo.ts');
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({ path: 'src/nuevo.ts', type: 'file' });
    expect(readFileSync(join(demo, 'src', 'nuevo.ts'), 'utf8')).toBe('');
    expect(changed).toEqual(['p1']);
    // It opens in the editor right away.
    const read = await app.inject({
      method: 'GET',
      url: '/api/projects/p1/files/content',
      query: { path: 'src/nuevo.ts' },
    });
    expect(read.json()).toMatchObject({ kind: 'text', editable: true, text: '' });
  });

  it('makes a folder, and the folders on the way', async () => {
    expect((await create('docs/guias/nueva', 'dir')).statusCode).toBe(201);
    expect(statSync(join(demo, 'docs', 'guias', 'nueva')).isDirectory()).toBe(true);
    expect((await create('a/b/c.txt')).statusCode).toBe(201);
    expect(existsSync(join(demo, 'a', 'b', 'c.txt'))).toBe(true);
  });

  it('never replaces what exists', async () => {
    for (const [path, type] of [
      ['a.ts', 'file'],
      ['src', 'dir'],
      ['src', 'file'],
    ] as const) {
      const response = await create(path, type);
      expect(response.statusCode, path).toBe(409);
      expect(code(response)).toBe('already_exists');
    }
    expect(readFileSync(join(demo, 'a.ts'), 'utf8')).toBe('const a = 1;\n');
    expect(changed).toEqual([]);
  });

  it('a file cannot become a folder on the way', async () => {
    const response = await create('a.ts/dentro.txt');
    expect(response.statusCode).toBe(400);
    expect(code(response)).toBe('not_a_folder');
  });

  it('refuses .git, "..", other projects, absolute paths and odd names', async () => {
    const bad = [
      '.git/hooks/pre-commit',
      '.GIT/x',
      'src/.git/x',
      '../escape.txt',
      'src/../../escape.txt',
      '../other/new.txt',
      '/etc/passwd',
      '',
      'a\0b',
      'con\\barra',
      'x'.repeat(300),
    ];
    for (const path of bad) {
      const response = await create(path);
      expect(response.statusCode, path).toBeGreaterThanOrEqual(400);
      expect(response.statusCode, path).toBeLessThan(500);
    }
    expect(existsSync(join(base, 'escape.txt'))).toBe(false);
    expect(existsSync(join(base, 'projects', 'other', 'new.txt'))).toBe(false);
    expect(readFileSync(join(demo, '.git', 'config'), 'utf8')).toBe('GIT');
    expect(changed).toEqual([]);
  });

  it('does not go through a link that leaves the project or enters .git', async () => {
    symlinkSync(base, join(demo, 'out'));
    symlinkSync(join(demo, '.git'), join(demo, 'gitlink'));
    for (const path of ['out/new.txt', 'gitlink/new.txt']) {
      expect((await create(path)).statusCode, path).toBeGreaterThanOrEqual(400);
    }
    expect(existsSync(join(base, 'new.txt'))).toBe(false);
    expect(existsSync(join(demo, '.git', 'new.txt'))).toBe(false);
  });

  it('keeps the folders of the system for the system', async () => {
    for (const path of ['specs', 'graphify-out', 'node_modules', 'web', 'api']) {
      const response = await create(path, 'dir');
      expect(response.statusCode, path).toBe(400);
    }
    // A removed repo's name is free again.
    expect((await create('gone', 'dir')).statusCode).toBe(201);
  });

  it('answers for an unknown project and a bad body', async () => {
    expect((await create('x.ts', 'file', 'nope')).statusCode).toBe(404);
    const bad = await app.inject({
      method: 'POST',
      url: '/api/projects/p1/files',
      payload: { path: 'x.ts', type: 'link' },
    });
    expect(bad.statusCode).toBe(400);
  });
});

describe('renaming and moving (F28)', () => {
  it('renames a file and moves it to another folder', async () => {
    const response = await move('a.ts', 'b.ts');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ path: 'b.ts' });
    expect(existsSync(join(demo, 'a.ts'))).toBe(false);
    expect(readFileSync(join(demo, 'b.ts'), 'utf8')).toBe('const a = 1;\n');
    expect((await move('b.ts', 'src/lib/c.ts')).statusCode).toBe(200);
    expect(readFileSync(join(demo, 'src', 'lib', 'c.ts'), 'utf8')).toBe('const a = 1;\n');
    expect(changed).toEqual(['p1', 'p1']);
  });

  it('renames a folder with everything in it', async () => {
    expect((await move('src', 'fuente')).statusCode).toBe(200);
    expect(readFileSync(join(demo, 'fuente', 'lib', 'x.ts'), 'utf8')).toBe('x');
    expect(existsSync(join(demo, 'src'))).toBe(false);
  });

  it('never overwrites, and the destination folder has to exist', async () => {
    writeFileSync(join(demo, 'b.ts'), 'B');
    const taken = await move('a.ts', 'b.ts');
    expect(taken.statusCode).toBe(409);
    expect(code(taken)).toBe('already_exists');
    expect(readFileSync(join(demo, 'b.ts'), 'utf8')).toBe('B');
    expect((await move('a.ts', 'src')).statusCode).toBe(409);
    expect((await move('a.ts', 'no/existe/a.ts')).statusCode).toBe(404);
    expect(existsSync(join(demo, 'no'))).toBe(false);
    expect(readFileSync(join(demo, 'a.ts'), 'utf8')).toBe('const a = 1;\n');
  });

  it('a folder cannot go inside itself', async () => {
    for (const to of ['src', 'src/lib/src', 'src/dentro']) {
      const response = await move('src', to);
      expect(response.statusCode, to).toBe(400);
      expect(code(response)).toBe('invalid_move');
    }
    expect(existsSync(join(demo, 'src', 'lib', 'x.ts'))).toBe(true);
  });

  it('a link that points into the folder does not get it inside itself either', async () => {
    symlinkSync(join(demo, 'src'), join(demo, 'alias'));
    const response = await move('src', 'alias/dentro');
    expect(response.statusCode).toBe(400);
    expect(existsSync(join(demo, 'src', 'lib', 'x.ts'))).toBe(true);
  });

  it('refuses .git, "..", other projects and what is not there', async () => {
    const cases: Array<[string, string]> = [
      ['.git/config', 'a-fuera.txt'],
      ['a.ts', '.git/a.ts'],
      ['a.ts', '../a.ts'],
      ['a.ts', '../other/a.ts'],
      ['../other/a.txt', 'robado.txt'],
      ['../../secret.txt', 'robado.txt'],
      ['a.ts', '/tmp/a.ts'],
    ];
    for (const [from, to] of cases) {
      const response = await move(from, to);
      expect(response.statusCode, `${from} -> ${to}`).toBeGreaterThanOrEqual(400);
      expect(response.statusCode, `${from} -> ${to}`).toBeLessThan(500);
    }
    expect((await move('no-esta.ts', 'x.ts')).statusCode).toBe(404);
    expect(readFileSync(join(base, 'secret.txt'), 'utf8')).toBe('SECRET');
    expect(readFileSync(join(demo, '.git', 'config'), 'utf8')).toBe('GIT');
    expect(readFileSync(join(base, 'projects', 'other', 'a.txt'), 'utf8')).toBe('OTHER');
    expect(changed).toEqual([]);
  });

  it('moves a link as a link, not what it points at', async () => {
    symlinkSync('a.ts', join(demo, 'enlace'));
    expect((await move('enlace', 'src/enlace')).statusCode).toBe(200);
    expect(readlinkSync(join(demo, 'src', 'enlace'))).toBe('a.ts');
    expect(readFileSync(join(demo, 'a.ts'), 'utf8')).toBe('const a = 1;\n');
  });

  it('the folders of the repos, specs and graphify-out stay where they are', async () => {
    const cases: Array<[string, string]> = [
      ['api', 'backend'],
      ['specs', 'especificaciones'],
      ['a.ts', 'api'],
      ['a.ts', 'specs'],
      ['a.ts', 'web'],
    ];
    for (const [from, to] of cases) {
      const response = await move(from, to);
      expect(response.statusCode, `${from} -> ${to}`).toBe(400);
      expect(code(response)).toBe('protected');
    }
    expect(existsSync(join(demo, 'api', 'main.py'))).toBe(true);
  });
});

describe('deleting (F28)', () => {
  it('deletes a file', async () => {
    const response = await remove('a.ts');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ path: 'a.ts' });
    expect(existsSync(join(demo, 'a.ts'))).toBe(false);
    expect(changed).toEqual(['p1']);
  });

  it('deletes a folder with everything inside', async () => {
    expect((await remove('src')).statusCode).toBe(200);
    expect(existsSync(join(demo, 'src'))).toBe(false);
    expect(existsSync(join(demo, 'a.ts'))).toBe(true);
  });

  it('deleting a link deletes the link only', async () => {
    symlinkSync(join(demo, 'src'), join(demo, 'alias'));
    symlinkSync(join(base, 'secret.txt'), join(demo, 'out.txt'));
    expect((await remove('alias')).statusCode).toBe(200);
    expect((await remove('out.txt')).statusCode).toBe(200);
    expect(existsSync(join(demo, 'alias'))).toBe(false);
    expect(existsSync(join(demo, 'src', 'lib', 'x.ts'))).toBe(true);
    expect(readFileSync(join(base, 'secret.txt'), 'utf8')).toBe('SECRET');
  });

  it('refuses .git, "..", the project folder, other projects and what is not there', async () => {
    for (const path of [
      '.git',
      '.git/config',
      '../other/a.txt',
      '../../secret.txt',
      '..',
      '.',
      '/etc',
    ]) {
      const response = await remove(path);
      expect(response.statusCode, path).toBeGreaterThanOrEqual(400);
      expect(response.statusCode, path).toBeLessThan(500);
    }
    expect((await remove('no-esta.ts')).statusCode).toBe(404);
    expect(existsSync(join(demo, '.git', 'config'))).toBe(true);
    expect(existsSync(join(demo, 'a.ts'))).toBe(true);
    expect(readFileSync(join(base, 'projects', 'other', 'a.txt'), 'utf8')).toBe('OTHER');
    expect(readFileSync(join(base, 'secret.txt'), 'utf8')).toBe('SECRET');
    expect(changed).toEqual([]);
  });

  it('does not delete through a link that leaves the project', async () => {
    symlinkSync(join(base, 'projects', 'other'), join(demo, 'otro'));
    expect((await remove('otro/a.txt')).statusCode).toBeGreaterThanOrEqual(400);
    expect(readFileSync(join(base, 'projects', 'other', 'a.txt'), 'utf8')).toBe('OTHER');
  });

  it('keeps the folders of the repos, specs and graphify-out', async () => {
    for (const path of ['api', 'specs', 'web', 'graphify-out']) {
      const response = await remove(path);
      expect(response.statusCode, path).toBe(400);
      expect(code(response)).toBe('protected');
    }
    expect(existsSync(join(demo, 'api', 'main.py'))).toBe(true);
    // Inside a repo, anything goes.
    expect((await remove('api/main.py')).statusCode).toBe(200);
  });
});

describe('the three changes wait for Claude (F28)', () => {
  it('are refused while a turn runs, and write nothing', async () => {
    let release!: () => void;
    const turn = queue.enqueue('p1', () => new Promise<void>((resolve) => (release = resolve)));
    const answers = await Promise.all([create('nuevo.ts'), move('a.ts', 'b.ts'), remove('a.ts')]);
    for (const response of answers) {
      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('project_busy');
    }
    expect(existsSync(join(demo, 'nuevo.ts'))).toBe(false);
    expect(existsSync(join(demo, 'a.ts'))).toBe(true);
    expect(changed).toEqual([]);
    release();
    await turn.promise;
    expect((await remove('a.ts')).statusCode).toBe(200);
  });
});
