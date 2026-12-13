import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createProjectPaths,
  PathError,
  slugify,
  validateSlug,
  type ProjectPaths,
} from '../src/projects/paths.js';

let base: string;
let root: string;
let paths: ProjectPaths;

// <base>/projects/demo       project under test
// <base>/projects/other      a sibling project
// <base>/outside/secret.txt  something Claude must never reach
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'devpod-paths-'));
  root = join(base, 'projects');
  const demo = join(root, 'demo');
  mkdirSync(join(demo, 'src'), { recursive: true });
  mkdirSync(join(root, 'other'), { recursive: true });
  mkdirSync(join(base, 'outside'));
  writeFileSync(join(base, 'outside', 'secret.txt'), 'secret');
  writeFileSync(join(root, 'other', 'token.txt'), 'other');
  writeFileSync(join(demo, 'src', 'index.ts'), '');

  symlinkSync(join(base, 'outside'), join(demo, 'link-out'));
  symlinkSync(join(base, 'outside', 'secret.txt'), join(demo, 'secret-link'));
  symlinkSync('../other', join(demo, 'link-other'));
  symlinkSync('src', join(demo, 'link-in'));
  symlinkSync('/etc', join(demo, 'etc'));
  symlinkSync(join(base, 'outside'), join(root, 'evil'));

  paths = createProjectPaths(root);
});

afterAll(() => rmSync(base, { recursive: true, force: true }));

async function rejection(slug: string, rel: string): Promise<PathError> {
  const error: unknown = await paths.resolveInProject(slug, rel).then(
    () => null,
    (e: unknown) => e,
  );
  if (!(error instanceof PathError)) throw new Error(`expected PathError for "${rel}"`);
  return error;
}

describe('validateSlug', () => {
  it.each(['demo', 'my-app-2', 'a', '0', 'a'.repeat(63)])('accepts %j', (slug) => {
    expect(validateSlug(slug)).toBe(slug);
  });

  it.each([
    '',
    '.',
    '..',
    '../x',
    'a/b',
    'a\\b',
    'a.b',
    'Demo',
    '-a',
    'a-',
    'con espacio',
    'ñandu',
    'a'.repeat(64),
    'demo\0',
    '/etc',
  ])('rejects %j', (slug) => {
    expect(() => validateSlug(slug)).toThrow(PathError);
  });
});

describe('slugify', () => {
  it.each([
    ['Mi Proyecto Ñandú!', 'mi-proyecto-nandu'],
    ['  API -- v2  ', 'api-v2'],
    ['../../etc/passwd', 'etc-passwd'],
    ['x'.repeat(70), 'x'.repeat(63)],
  ])('%j -> %j', (name, slug) => {
    expect(slugify(name)).toBe(slug);
  });

  it('rejects names without usable characters', () => {
    expect(() => slugify('¡¿!?')).toThrow(PathError);
  });
});

describe('projectDir', () => {
  it('joins the root and the slug', () => {
    expect(paths.projectDir('demo')).toBe(join(root, 'demo'));
  });

  it('refuses invalid slugs before touching the filesystem', () => {
    expect(() => paths.projectDir('../outside')).toThrow(PathError);
  });
});

describe('resolveInProject accepts', () => {
  it.each([
    ['', ''],
    ['.', ''],
    ['src/index.ts', 'src/index.ts'],
    ['./src/./index.ts', 'src/index.ts'],
    ['src/new/file.ts', 'src/new/file.ts'],
    ['link-in/index.ts', 'link-in/index.ts'],
    ['%2e%2e/x', '%2e%2e/x'],
    ['..hidden', '..hidden'],
  ])('%j', async (rel, expected) => {
    await expect(paths.resolveInProject('demo', rel)).resolves.toBe(join(root, 'demo', expected));
  });
});

describe('resolveInProject rejects', () => {
  it.each([
    ['/etc/passwd', 'absolute_path'],
    ['/workspace/projects/demo/src', 'absolute_path'],
    ['../other/token.txt', 'parent_segment'],
    ['src/../../other', 'parent_segment'],
    ['src/..', 'parent_segment'],
    ['..', 'parent_segment'],
    ['src\\..\\..\\other', 'parent_segment'],
    ['a\0b', 'invalid_path'],
    ['x'.repeat(5000), 'invalid_path'],
    ['link-out/secret.txt', 'outside_project'],
    ['link-out', 'outside_project'],
    ['link-out/new-file.txt', 'outside_project'],
    ['link-out/deep/new/file.txt', 'outside_project'],
    ['secret-link', 'outside_project'],
    ['link-other/token.txt', 'outside_project'],
    ['etc/passwd', 'outside_project'],
  ])('%j (%s)', async (rel, code) => {
    expect((await rejection('demo', rel)).code).toBe(code);
  });

  it('a project folder that is itself a symlink', async () => {
    expect((await rejection('evil', 'secret.txt')).code).toBe('outside_project');
  });

  it('a project folder that does not exist', async () => {
    expect((await rejection('ghost', 'x')).code).toBe('outside_project');
  });

  it('an invalid slug', async () => {
    expect((await rejection('../outside', 'secret.txt')).code).toBe('invalid_slug');
  });
});
