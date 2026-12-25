import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  chmodSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  FILE_EDIT_LIMIT,
  fileContentSchema,
  writeFileResultSchema,
  type FileContent,
} from '@devpod/shared';
import type { Database } from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
let written: string[];

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'devpod-write-'));
  demo = join(base, 'projects', 'demo');
  mkdirSync(join(demo, 'src'), { recursive: true });
  mkdirSync(join(demo, '.git'));
  mkdirSync(join(base, 'projects', 'other'));
  writeFileSync(join(base, 'secret.txt'), 'SECRET');
  writeFileSync(join(base, 'projects', 'other', 'a.txt'), 'OTHER');
  writeFileSync(join(demo, '.git', 'config'), 'GIT');
  writeFileSync(join(demo, 'a.ts'), 'const a = 1;\n');
  db = openDatabase(join(base, 'db.sqlite'));
  const add = db.prepare(
    'INSERT INTO projects (id, slug, name, repo_url, status) VALUES (?, ?, ?, ?, ?)',
  );
  add.run('p1', 'demo', 'Demo', 'https://github.com/acme/demo', 'ready');
  add.run('p2', 'nuevo', 'Nuevo', 'https://github.com/acme/nuevo', 'creating');
  queue = new TurnQueue();
  written = [];
  app = buildApp({
    auth: openAccess,
    projects: {} as never,
    files: createProjectFiles({
      db,
      paths: createProjectPaths(join(base, 'projects')),
      queue,
      onWritten: (projectId) => written.push(projectId),
    }),
  });
});

afterEach(async () => {
  await app.close();
  db.close();
  rmSync(base, { recursive: true, force: true });
});

const open = async (path: string): Promise<Extract<FileContent, { kind: 'text' }>> => {
  const response = await app.inject({
    method: 'GET',
    url: '/api/projects/p1/files/content',
    query: { path },
  });
  const content = fileContentSchema.parse(response.json());
  if (content.kind !== 'text') throw new Error('not text');
  return content;
};
const put = (payload: object, id = 'p1') =>
  app.inject({ method: 'PUT', url: `/api/projects/${id}/files/content`, payload });
const save = async (path: string, text: string, extra: object = {}) =>
  put({ path, text, version: (await open(path)).version, ...extra });

describe('reading says if a file can be edited (F26)', () => {
  it('a whole UTF-8 text file is editable and has a version', async () => {
    const file = await open('a.ts');
    expect(file.editable).toBe(true);
    expect(file.version).not.toBe('');
  });

  it('a cut file, or one that is not UTF-8, is not', async () => {
    writeFileSync(join(demo, 'big.txt'), 'x'.repeat(FILE_EDIT_LIMIT + 10));
    expect((await open('big.txt')).editable).toBe(false);
    writeFileSync(join(demo, 'latin.txt'), Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
    expect((await open('latin.txt')).editable).toBe(false);
  });
});

describe('PUT /api/projects/:id/files/content (F26)', () => {
  it('replaces the text, answers the new size and version, and tells the changes to refresh', async () => {
    const before = await open('a.ts');
    const response = await put({ path: 'a.ts', text: 'const b = 22;\n', version: before.version });
    expect(response.statusCode).toBe(200);
    const result = writeFileResultSchema.parse(response.json());
    expect(result).toMatchObject({ path: 'a.ts', size: 14 });
    expect(result.version).not.toBe(before.version);
    expect(readFileSync(join(demo, 'a.ts'), 'utf8')).toBe('const b = 22;\n');
    expect((await open('a.ts')).version).toBe(result.version);
    expect(written).toEqual(['p1']);
    // No temporary file is left behind.
    expect(readdirSync(demo).filter((name) => name.includes('.tmp'))).toEqual([]);
  });

  it('keeps the permissions, the CRLF line endings and the BOM', async () => {
    const path = join(demo, 'run.sh');
    writeFileSync(
      path,
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('a\r\nb\r\n')]),
    );
    chmodSync(path, 0o755);
    const response = await save('run.sh', 'a\r\nb\r\nc\r\n');
    expect(response.statusCode).toBe(200);
    const bytes = readFileSync(path);
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(bytes.subarray(3).toString()).toBe('a\r\nb\r\nc\r\n');
    expect(statSync(path).mode & 0o777).toBe(0o755);
  });

  it('writes accents and emoji as UTF-8', async () => {
    expect((await save('a.ts', 'ñandú 🚀\n')).statusCode).toBe(200);
    expect(readFileSync(join(demo, 'a.ts'), 'utf8')).toBe('ñandú 🚀\n');
  });

  it('can empty a file', async () => {
    expect((await save('a.ts', '')).statusCode).toBe(200);
    expect(readFileSync(join(demo, 'a.ts'), 'utf8')).toBe('');
  });

  it('a file changed since it was opened is not overwritten, unless the user insists', async () => {
    const opened = await open('a.ts');
    writeFileSync(join(demo, 'a.ts'), 'otro cambio\n');
    const refused = await put({ path: 'a.ts', text: 'mine\n', version: opened.version });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toBe('file_changed');
    expect(readFileSync(join(demo, 'a.ts'), 'utf8')).toBe('otro cambio\n');
    expect(written).toEqual([]);

    const forced = await put({
      path: 'a.ts',
      text: 'mine\n',
      version: opened.version,
      force: true,
    });
    expect(forced.statusCode).toBe(200);
    expect(readFileSync(join(demo, 'a.ts'), 'utf8')).toBe('mine\n');
  });

  it('is refused while a turn runs in the project, and nothing is written', async () => {
    const opened = await open('a.ts');
    let release!: () => void;
    const turn = queue.enqueue('p1', () => new Promise<void>((resolve) => (release = resolve)));
    const response = await put({ path: 'a.ts', text: 'x\n', version: opened.version });
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe('project_busy');
    expect(readFileSync(join(demo, 'a.ts'), 'utf8')).toBe('const a = 1;\n');
    release();
    await turn.promise;
    // And works again when it is over.
    expect((await put({ path: 'a.ts', text: 'x\n', version: opened.version })).statusCode).toBe(
      200,
    );
  });

  it('runs inside the project slot, so a turn cannot start in the middle', async () => {
    const opened = await open('a.ts');
    const slot = vi.spyOn(queue, 'enqueue');
    await put({ path: 'a.ts', text: 'x\n', version: opened.version });
    expect(slot).toHaveBeenCalledWith('p1', expect.any(Function));
  });

  it('refuses the .git folder, paths that leave the project and other projects', async () => {
    for (const path of [
      '.git/config',
      'src/../.git/config',
      '../../secret.txt',
      '../other/a.txt',
    ]) {
      const response = await put({ path, text: 'PWNED', version: 'x', force: true });
      expect(response.statusCode, path).toBeGreaterThanOrEqual(400);
      expect(response.statusCode, path).toBeLessThan(500);
    }
    expect(readFileSync(join(demo, '.git', 'config'), 'utf8')).toBe('GIT');
    expect(readFileSync(join(base, 'secret.txt'), 'utf8')).toBe('SECRET');
    expect(readFileSync(join(base, 'projects', 'other', 'a.txt'), 'utf8')).toBe('OTHER');
    expect(written).toEqual([]);
  });

  it('refuses an absolute path', async () => {
    const response = await put({ path: join(base, 'secret.txt'), text: 'PWNED', version: 'x' });
    expect(response.statusCode).toBe(400);
    expect(readFileSync(join(base, 'secret.txt'), 'utf8')).toBe('SECRET');
  });

  it('a link that leaves the project is not followed, one inside is saved at its target', async () => {
    symlinkSync(join(base, 'secret.txt'), join(demo, 'out.txt'));
    const out = await put({ path: 'out.txt', text: 'PWNED', version: 'x', force: true });
    expect(out.statusCode).toBeGreaterThanOrEqual(400);
    expect(readFileSync(join(base, 'secret.txt'), 'utf8')).toBe('SECRET');

    symlinkSync(join(demo, 'a.ts'), join(demo, 'src', 'link.ts'));
    expect((await save('src/link.ts', 'via link\n')).statusCode).toBe(200);
    expect(readFileSync(join(demo, 'a.ts'), 'utf8')).toBe('via link\n');
    // The link itself is still a link.
    expect(statSync(join(demo, 'src', 'link.ts')).isFile()).toBe(true);
  });

  it('only existing regular files: no new files, no folders', async () => {
    const created = await put({ path: 'nuevo.ts', text: 'x', version: 'x', force: true });
    expect(created.statusCode).toBe(404);
    expect(readdirSync(demo)).not.toContain('nuevo.ts');
    const folder = await put({ path: 'src', text: 'x', version: 'x', force: true });
    expect(folder.statusCode).toBe(400);
  });

  it('refuses a file that is binary, not UTF-8 or too big, even when forced', async () => {
    writeFileSync(join(demo, 'bin.dat'), Buffer.from([1, 0, 2]));
    writeFileSync(join(demo, 'latin.txt'), Buffer.from([0x63, 0xe9]));
    writeFileSync(join(demo, 'big.txt'), 'x'.repeat(FILE_EDIT_LIMIT + 1));
    for (const path of ['bin.dat', 'latin.txt', 'big.txt']) {
      const response = await put({ path, text: 'x', version: 'x', force: true });
      expect(response.statusCode, path).toBe(400);
      expect(response.json().error, path).toBe('not_editable');
    }
    expect([...readFileSync(join(demo, 'latin.txt'))]).toEqual([0x63, 0xe9]);
  });

  it('refuses a text over the limit (413) or with a NUL (400)', async () => {
    const opened = await open('a.ts');
    const big = await put({
      path: 'a.ts',
      text: 'é'.repeat(FILE_EDIT_LIMIT / 2 + 1),
      version: opened.version,
    });
    expect(big.statusCode).toBe(413);
    const nul = await put({ path: 'a.ts', text: 'a\0b', version: opened.version });
    expect(nul.statusCode).toBe(400);
    expect(readFileSync(join(demo, 'a.ts'), 'utf8')).toBe('const a = 1;\n');
  });

  it('saves a text right at the limit', async () => {
    const response = await save('a.ts', 'x'.repeat(FILE_EDIT_LIMIT));
    expect(response.statusCode).toBe(200);
    expect(statSync(join(demo, 'a.ts')).size).toBe(FILE_EDIT_LIMIT);
  });

  it('a bad body, an unknown project and a project still being created fail clearly', async () => {
    expect((await put({ path: 'a.ts' })).statusCode).toBe(400);
    expect((await put({ path: '', text: '', version: '' })).statusCode).toBe(400);
    expect((await put({ path: 'a.ts', text: '', version: '' }, 'nope')).statusCode).toBe(404);
    expect((await put({ path: 'a.ts', text: '', version: '' }, 'p2')).statusCode).toBe(409);
  });

  it('answers in Spanish', async () => {
    const response = await put({ path: 'a.ts', text: 'x', version: 'viejo' });
    expect(response.json().message).toBe('El archivo cambió en el proyecto desde que lo abriste.');
  });
});
