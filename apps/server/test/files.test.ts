import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileContentSchema, folderListingSchema, FILE_TEXT_LIMIT } from '@devpod/shared';
import type { Database } from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { openDatabase } from '../src/db/index.js';
import { attachment } from '../src/routes/files.js';
import { createProjectFiles } from '../src/projects/files.js';
import { createProjectPaths } from '../src/projects/paths.js';
import { openAccess } from './helpers/auth.js';

let base: string;
let demo: string;
let db: Database;
let app: FastifyInstance;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'devpod-files-'));
  demo = join(base, 'projects', 'demo');
  mkdirSync(join(demo, 'src', 'lib'), { recursive: true });
  mkdirSync(join(demo, '.git'));
  mkdirSync(join(base, 'projects', 'other'));
  writeFileSync(join(base, 'secret.txt'), 'TOP-SECRET');
  writeFileSync(join(base, 'projects', 'other', 'a.txt'), 'TOP-SECRET');
  writeFileSync(join(demo, '.git', 'config'), 'TOP-SECRET');
  writeFileSync(join(demo, 'README.md'), '# Hola ñandú\n');
  writeFileSync(join(demo, 'a10.ts'), '');
  writeFileSync(join(demo, 'a9.ts'), 'export const x = 1;\n');
  writeFileSync(join(demo, 'src', 'index.ts'), 'x');
  db = openDatabase(join(base, 'db.sqlite'));
  const add = db.prepare(
    'INSERT INTO projects (id, slug, name, repo_url, status) VALUES (?, ?, ?, ?, ?)',
  );
  add.run('p1', 'demo', 'Demo', 'https://github.com/acme/demo', 'ready');
  add.run('p2', 'nuevo', 'Nuevo', 'https://github.com/acme/nuevo', 'creating');
  add.run('p3', 'viejo', 'Viejo', 'https://github.com/acme/viejo', 'archived');
  const paths = createProjectPaths(join(base, 'projects'));
  app = buildApp({
    auth: openAccess,
    projects: {} as never,
    files: createProjectFiles({ db, paths }),
  });
});

afterEach(async () => {
  await app.close();
  db.close();
  rmSync(base, { recursive: true, force: true });
});

const list = (path?: string, id = 'p1') =>
  app.inject({
    method: 'GET',
    url: `/api/projects/${id}/files`,
    ...(path === undefined ? {} : { query: { path } }),
  });
const read = (path: string, id = 'p1') =>
  app.inject({ method: 'GET', url: `/api/projects/${id}/files/content`, query: { path } });

describe('GET /api/projects/:id/files', () => {
  it('lists one folder: folders first, natural order, never .git', async () => {
    const root = folderListingSchema.parse((await list()).json());
    expect(root).toEqual({
      path: '',
      truncated: false,
      entries: [
        { name: 'src', type: 'dir' },
        { name: 'a9.ts', type: 'file' },
        { name: 'a10.ts', type: 'file' },
        { name: 'README.md', type: 'file' },
      ],
    });
    expect((await list('src/')).json()).toMatchObject({
      path: 'src',
      entries: [
        { name: 'lib', type: 'dir' },
        { name: 'index.ts', type: 'file' },
      ],
    });
  });

  it('links inside the project work; the ones that leave it are blocked', async () => {
    rmSync(join(demo, 'src'), { recursive: true });
    mkdirSync(join(demo, 'real'));
    symlinkSync('real', join(demo, 'in'));
    symlinkSync(join(base, 'secret.txt'), join(demo, 'out'));
    symlinkSync('nowhere', join(demo, 'broken'));
    symlinkSync('.git', join(demo, 'repo'));
    const { entries } = folderListingSchema.parse((await list()).json());
    const types = Object.fromEntries(entries.map(({ name, type }) => [name, type]));
    expect(types).toMatchObject({
      real: 'dir',
      in: 'dir',
      out: 'blocked',
      broken: 'blocked',
      repo: 'blocked',
    });
  });

  it('says what is wrong with the path or the project', async () => {
    expect((await list('nope')).statusCode).toBe(404);
    expect((await list('README.md')).json()).toMatchObject({ error: 'not_a_folder' });
    expect((await list('', 'p2')).statusCode).toBe(409);
    expect((await list('', 'p3')).statusCode).toBe(404);
    expect((await list('', 'nope')).statusCode).toBe(404);
  });
});

describe('GET /api/projects/:id/files/content', () => {
  it('sends text, and cuts a long one without breaking a character', async () => {
    expect(fileContentSchema.parse((await read('README.md')).json())).toMatchObject({
      kind: 'text',
      path: 'README.md',
      size: Buffer.byteLength('# Hola ñandú\n'),
      text: '# Hola ñandú\n',
      truncated: false,
      editable: true,
    });
    // One byte first, so the limit falls in the middle of a two-byte character.
    writeFileSync(join(demo, 'big.txt'), 'a' + 'ñ'.repeat(FILE_TEXT_LIMIT));
    const big = fileContentSchema.parse((await read('big.txt')).json());
    if (big.kind !== 'text') throw new Error(big.kind);
    expect(big.truncated).toBe(true);
    expect(big.editable).toBe(false);
    expect(big.text).toMatch(/^añ+$/);
    expect((await read('a10.ts')).json()).toMatchObject({ kind: 'text', text: '', size: 0 });
  });

  it('sends images as data, and says when a file is binary or too large', async () => {
    writeFileSync(join(demo, 'logo.PNG'), Buffer.from([0x89, 0x50, 0, 1]));
    expect((await read('logo.PNG')).json()).toMatchObject({
      kind: 'image',
      mediaType: 'image/png',
      data: 'iVAAAQ==',
    });
    writeFileSync(join(demo, 'huge.jpg'), Buffer.alloc(5 * 1024 * 1024 + 1));
    expect((await read('huge.jpg')).json()).toMatchObject({ kind: 'binary', reason: 'too_large' });
    writeFileSync(join(demo, 'app.bin'), Buffer.from([1, 0, 2]));
    expect((await read('app.bin')).json()).toMatchObject({ kind: 'binary', reason: 'binary' });
  });

  it('never leaves the project nor reads .git', async () => {
    symlinkSync(join(base, 'secret.txt'), join(demo, 'out'));
    symlinkSync('../other', join(demo, 'sibling'));
    symlinkSync('.git', join(demo, 'repo'));
    symlinkSync('/proc/self', join(demo, 'proc'));
    for (const path of [
      '../other/a.txt',
      '/etc/passwd',
      'src/../../other/a.txt',
      'out',
      'sibling/a.txt',
      '.git/config',
      './.git/config',
      'repo/config',
      'proc/environ',
      'a\0b',
    ]) {
      const res = await read(path);
      expect(res.statusCode, path).toBe(400);
      expect(res.body, path).not.toContain('TOP-SECRET');
    }
    expect((await list('.git')).statusCode).toBe(400);
    expect((await list('..')).statusCode).toBe(400);
  });

  it('a folder, a pipe and a missing file are errors, and the pipe does not hang', async () => {
    execFileSync('mkfifo', [join(demo, 'pipe')]);
    expect((await read('src')).json()).toMatchObject({ error: 'not_a_file' });
    expect((await read('pipe')).json()).toMatchObject({ error: 'not_a_file' });
    expect((await read('nope.ts')).statusCode).toBe(404);
    expect((await read('README.md/x')).statusCode).toBe(404);
    expect((await read('')).statusCode).toBe(400);
  });
});

describe('GET /api/projects/:id/files/download (F25)', () => {
  const download = (path: string | undefined, id = 'p1') =>
    app.inject({
      method: 'GET',
      url: `/api/projects/${id}/files/download`,
      ...(path === undefined ? {} : { query: { path } }),
    });

  it('hands over the file as it is, as an attachment that is never shown as a page', async () => {
    const res = await download('README.md');
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.toString('utf8')).toBe('# Hola ñandú\n');
    expect(res.headers['content-type']).toBe('application/octet-stream');
    expect(res.headers['content-length']).toBe(String(Buffer.byteLength('# Hola ñandú\n')));
    expect(res.headers['content-disposition']).toBe(
      `attachment; filename="README.md"; filename*=UTF-8''README.md`,
    );
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toBe('private, no-store');
    // A file in a folder is named by its own name, not its path.
    const nested = await download('src/index.ts');
    expect(nested.rawPayload.toString()).toBe('x');
    expect(nested.headers['content-disposition']).toContain('filename="index.ts"');
  });

  it('gives back every byte of a binary file, and of one far bigger than the explorer shows', async () => {
    const everyByte = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
    writeFileSync(join(demo, 'bytes.bin'), everyByte);
    const small = await download('bytes.bin');
    expect(Buffer.compare(small.rawPayload, everyByte)).toBe(0);

    // Several megabytes: past the limits of the viewer (512 KB of text, 5 MB of image).
    const big = randomBytes(6 * 1024 * 1024 + 123);
    writeFileSync(join(demo, 'big.bin'), big);
    const res = await download('big.bin');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-length']).toBe(String(big.length));
    expect(res.rawPayload.length).toBe(big.length);
    expect(createHash('sha256').update(res.rawPayload).digest('hex')).toBe(
      createHash('sha256').update(big).digest('hex'),
    );
  });

  it('an empty file is an empty download', async () => {
    const res = await download('a10.ts');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-length']).toBe('0');
    expect(res.rawPayload.length).toBe(0);
  });

  it('keeps a name with quotes, accents or semicolons from changing the header', async () => {
    const name = 'a "b";%é.txt';
    writeFileSync(join(demo, name), 'ok');
    const res = await download(name);
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.toString()).toBe('ok');
    const header = String(res.headers['content-disposition']);
    expect(header).toBe(
      `attachment; filename="a _b____.txt"; filename*=UTF-8''a%20%22b%22%3B%25%C3%A9.txt`,
    );
    // The same function, with what a header must never carry.
    expect(attachment('x\r\nSet-Cookie: a=b.txt')).not.toMatch(/[\r\n]/);
    expect(attachment("it's (1) *.txt")).toContain("filename*=UTF-8''it%27s%20%281%29%20%2A.txt");
  });

  it('says the file is gone or is not a file, and has nothing to say about a bad path', async () => {
    expect((await download('nope.ts')).statusCode).toBe(404);
    expect((await download('nope.ts')).json()).toMatchObject({ error: 'file_not_found' });
    expect((await download('src')).json()).toMatchObject({ error: 'not_a_file' });
    expect((await download('README.md/x')).statusCode).toBe(404);
    expect((await download(undefined)).statusCode).toBe(400);
    expect((await download('')).statusCode).toBe(400);
  });

  it('never goes out of the project, into .git, or through a link that leaves it', async () => {
    symlinkSync(join(base, 'secret.txt'), join(demo, 'out'));
    symlinkSync('.git', join(demo, 'repo'));
    symlinkSync('/proc/self', join(demo, 'proc'));
    execFileSync('mkfifo', [join(demo, 'pipe')]);
    for (const path of [
      '../other/a.txt',
      '/etc/passwd',
      'src/../../other/a.txt',
      '../secret.txt',
      '.git/config',
      './.git/config',
      'out',
      'repo/config',
      'proc/environ',
      'a\0b',
    ]) {
      const res = await download(path);
      expect(res.statusCode, path).toBe(400);
      expect(res.body, path).not.toContain('TOP-SECRET');
      expect(res.headers['content-disposition'], path).toBeUndefined();
    }
    // A pipe is not a file: it is refused, and does not hang.
    expect((await download('pipe')).json()).toMatchObject({ error: 'not_a_file' });
  });

  it('is only for a project that is ready', async () => {
    expect((await download('a.txt', 'p2')).statusCode).toBe(409);
    expect((await download('a.txt', 'p3')).statusCode).toBe(404);
    expect((await download('a.txt', 'nope')).statusCode).toBe(404);
  });

  it('leaves the file free to be deleted once it was sent', async () => {
    writeFileSync(join(demo, 'temp.bin'), randomBytes(1024));
    expect((await download('temp.bin')).statusCode).toBe(200);
    rmSync(join(demo, 'temp.bin'));
    expect((await download('temp.bin')).statusCode).toBe(404);
  });
});
