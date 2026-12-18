import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { diffSummarySchema, publishResultSchema, syncResultSchema } from '@devpod/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TurnQueue } from '../src/agent/queue.js';
import { buildApp } from '../src/app.js';
import { Vault } from '../src/credentials/vault.js';
import type { Database } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import { createProjectChanges, mergePrompt } from '../src/projects/changes.js';
import { createProjectPaths } from '../src/projects/paths.js';
import type { ProjectService } from '../src/projects/service.js';
import { openAccess } from './helpers/auth.js';

const TOKEN = 'github_pat_SYNCTEST0000000000000000';
const vault = new Vault(randomBytes(32));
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

interface StartedTurn {
  projectId: string;
  title: string;
  prompt: string;
  afterTurn: () => Promise<void>;
}

let root: string;
let remote: string;
let dir: string;
/** Someone else's clone: what lands on GitHub without passing through the pod. */
let other: string;
let db: Database;
let app: FastifyInstance;
let queue: TurnQueue;
let turns: StartedTurn[];

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      PATH: process.env['PATH'],
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'claude',
      GIT_AUTHOR_EMAIL: 'c@c',
      GIT_COMMITTER_NAME: 'claude',
      GIT_COMMITTER_EMAIL: 'c@c',
    },
  }).trim();

/** A commit pushed to GitHub's preview branch from the other clone. */
function commitOnGitHub(file: string, content: string, message: string): string {
  writeFileSync(join(other, file), content);
  git(other, 'add', '-A');
  git(other, 'commit', '-q', '-m', message);
  git(other, 'push', '-q', 'origin', 'HEAD:preview');
  return git(other, 'rev-parse', 'HEAD');
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'devpod-sync-test-'));
  remote = join(root, 'remote.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  mkdirSync(join(root, 'p'));
  dir = join(root, 'p', 'tienda');
  git(root, 'clone', '-q', remote, dir);
  writeFileSync(join(dir, 'a.txt'), 'uno\ndos\ntres\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  git(dir, 'push', '-q', 'origin', 'HEAD:main', 'HEAD:preview');
  other = join(root, 'other');
  git(root, 'clone', '-q', '-b', 'preview', remote, other);

  db = new BetterSqlite3(':memory:');
  db.pragma('foreign_keys = ON');
  migrate(db);
  db.prepare(
    `INSERT INTO projects (id, slug, name, repo_url, preview_branch, status, base_commit)
     VALUES ('p1', 'tienda', 'Tienda', ?, 'preview', 'ready', ?)`,
  ).run(remote, git(dir, 'rev-parse', 'HEAD'));
  const secret = vault.encrypt(TOKEN, 'p1');
  db.prepare(
    'INSERT INTO credentials (id, project_id, ciphertext, iv, auth_tag, key_version) VALUES (?, ?, ?, ?, ?, ?)',
  ).run('c1', 'p1', secret.ciphertext, secret.iv, secret.authTag, secret.keyVersion);

  queue = new TurnQueue();
  turns = [];
  app = buildApp({
    auth: openAccess,
    projects,
    changes: createProjectChanges({
      db,
      paths: createProjectPaths(join(root, 'p')),
      queue,
      vault,
      author: { name: 'DevPod', email: 'devpod@test' },
      startTurn: (projectId, title, prompt, afterTurn) => {
        turns.push({ projectId, title, prompt, afterTurn });
        return 's-merge';
      },
    }),
  });
});

afterEach(async () => {
  await app.close();
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const sync = () => app.inject({ method: 'POST', url: '/api/projects/p1/sync' });
const base = () =>
  (db.prepare("SELECT base_commit FROM projects WHERE id = 'p1'").get() as { base_commit: string })
    .base_commit;
const summary = async () =>
  diffSummarySchema.parse(
    (await app.inject({ method: 'GET', url: '/api/projects/p1/diff' })).json(),
  );

function allText(folder: string): string {
  let out = '';
  for (const entry of readdirSync(folder, { withFileTypes: true, recursive: true })) {
    const path = join(entry.parentPath, entry.name);
    if (entry.isFile() && statSync(path).size < 1_000_000) out += readFileSync(path, 'latin1');
  }
  return out;
}

describe('POST /api/projects/:id/sync', () => {
  it('says so when everything on GitHub is already here', async () => {
    const res = await sync();
    expect(res.statusCode).toBe(200);
    const result = syncResultSchema.parse(res.json());
    expect(result.repos).toEqual([
      expect.objectContaining({ repo: 'main', status: 'up_to_date', behind: 0, error: null }),
    ]);
    expect(result.sessionId).toBeNull();
    expect(turns).toEqual([]);
  });

  it('moves a clean folder to GitHub by itself and the diff starts there', async () => {
    const upstream = commitOnGitHub('b.txt', 'de GitHub\n', 'feat: desde GitHub');
    const result = syncResultSchema.parse((await sync()).json());
    expect(result.repos[0]).toMatchObject({ status: 'fast_forwarded', upstream, behind: 1 });
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(upstream);
    expect(git(dir, 'rev-parse', 'refs/remotes/origin/preview')).toBe(upstream);
    expect(base()).toBe(upstream);
    expect(result.diff.files).toEqual([]);
    expect(turns).toEqual([]);
    // Nothing of the server's import is left behind, and the token never reached the folder.
    expect(git(dir, 'for-each-ref', 'refs/devpod')).toBe('');
    expect(allText(dir)).not.toContain(TOKEN);
  });

  it('asks Claude to merge when both sides have commits, then the diff and Publish follow', async () => {
    const upstream = commitOnGitHub('a.txt', 'UNO\ndos\ntres\n', 'fix: mayúsculas en GitHub');
    writeFileSync(join(dir, 'a.txt'), 'uno\ndos\ntres\ncuatro\n');
    git(dir, 'commit', '-q', '-am', 'feat: cuatro en el pod');
    const head = git(dir, 'rev-parse', 'HEAD');
    const before = base();

    const res = await sync();
    expect(res.statusCode).toBe(200);
    const result = syncResultSchema.parse(res.json());
    expect(result.repos[0]).toMatchObject({ status: 'needs_merge', upstream, behind: 1 });
    expect(result.sessionId).toBe('s-merge');
    // The folder is untouched: only GitHub's commit is there, for Claude's merge.
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(dir, 'rev-parse', 'refs/remotes/origin/preview')).toBe(upstream);
    expect(base()).toBe(before);
    expect(turns).toHaveLength(1);
    expect(turns[0]?.title).toBe('Traer cambios de GitHub');
    expect(turns[0]?.prompt).toContain('git merge --no-edit origin/preview');

    // Claude's turn: the merge (no conflict here: different lines).
    git(dir, 'merge', '-q', '--no-edit', 'origin/preview');
    await turns[0]?.afterTurn();
    expect(base()).toBe(upstream);
    const after = await summary();
    expect(after.files.map((f) => f.path)).toEqual(['a.txt']);
    expect(after.additions).toBe(1);

    // Publish is a fast-forward again.
    const published = await app.inject({
      method: 'POST',
      url: '/api/projects/p1/publish',
      payload: { version: after.version, message: 'merge: GitHub' },
    });
    expect(published.statusCode).toBe(200);
    const { commit } = publishResultSchema.parse(published.json());
    expect(git(remote, 'rev-parse', 'refs/heads/preview')).toBe(commit);
  });

  it('leaves the base alone when Claude did not merge', async () => {
    commitOnGitHub('b.txt', 'de GitHub\n', 'feat: desde GitHub');
    writeFileSync(join(dir, 'c.txt'), 'local\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'feat: local');
    const before = base();
    await sync();
    await turns[0]?.afterTurn();
    expect(base()).toBe(before);
  });

  it('does not fast-forward over uncommitted work: Claude merges it', async () => {
    commitOnGitHub('b.txt', 'de GitHub\n', 'feat: desde GitHub');
    writeFileSync(join(dir, 'a.txt'), 'pendiente\n');
    const head = git(dir, 'rev-parse', 'HEAD');
    const result = syncResultSchema.parse((await sync()).json());
    expect(result.repos[0]?.status).toBe('needs_merge');
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(head);
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('pendiente\n');
  });

  it('reports a branch GitHub does not have yet', async () => {
    db.prepare("UPDATE projects SET preview_branch = 'nueva' WHERE id = 'p1'").run();
    const result = syncResultSchema.parse((await sync()).json());
    expect(result.repos[0]).toMatchObject({ status: 'no_remote_branch', upstream: null });
  });

  it('reads GitHub from the stored URL, never through the folder git config', async () => {
    const upstream = commitOnGitHub('b.txt', 'de GitHub\n', 'feat: desde GitHub');
    const elsewhere = join(root, 'elsewhere.git');
    git(root, 'init', '-q', '--bare', elsewhere);
    git(dir, 'config', `url.${elsewhere}.insteadOf`, remote);
    git(dir, 'config', 'remote.origin.url', elsewhere);
    const result = syncResultSchema.parse((await sync()).json());
    expect(result.repos[0]).toMatchObject({ status: 'fast_forwarded', upstream });
    expect(allText(join(root, 'elsewhere.git'))).not.toContain(TOKEN);
  });

  it('fails without changing anything when GitHub cannot be read', async () => {
    db.prepare("UPDATE projects SET repo_url = ? WHERE id = 'p1'").run(join(root, 'nada.git'));
    const head = git(dir, 'rev-parse', 'HEAD');
    const res = await sync();
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.json()).toMatchObject({ error: expect.stringMatching(/^fetch_/) });
    expect(res.body).not.toContain(TOKEN);
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(head);
  });

  it('refuses while a turn runs', async () => {
    let release = () => {};
    void queue.enqueue('p1', () => new Promise<void>((resolve) => (release = resolve)));
    const res = await sync();
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'project_busy' });
    release();
  });
});

describe('mergePrompt', () => {
  it('names each repo, its branch and the commits to merge', () => {
    const text = mergePrompt([
      { path: '', branch: 'preview', behind: 1 },
      { path: 'api', branch: 'main', behind: 3 },
    ]);
    expect(text).toContain('En la carpeta del proyecto');
    expect(text).toContain('`git merge --no-edit origin/preview` (1 commit nuevo en GitHub)');
    expect(text).toContain('`api/`');
    expect(text).toContain('`git merge --no-edit origin/main` (3 commits nuevos en GitHub)');
    expect(text).toContain('No hagas push');
  });
});
