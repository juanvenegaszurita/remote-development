import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  existsSync,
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
import { gitResultSchema, gitStatusSchema, type GitOperation } from '@devpod/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TurnQueue } from '../src/agent/queue.js';
import { buildApp } from '../src/app.js';
import { Vault } from '../src/credentials/vault.js';
import type { Database } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import { createProjectChanges } from '../src/projects/changes.js';
import { createProjectPaths } from '../src/projects/paths.js';
import type { ProjectService } from '../src/projects/service.js';
import { openAccess } from './helpers/auth.js';

const TOKEN = 'github_pat_GITOPS00000000000000000000';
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
  title: string;
  prompt: string;
  provider: string | undefined;
  afterTurn: () => Promise<void>;
}

let root: string;
let remote: string;
let dir: string;
/** Someone else's clone: what lands on GitHub without passing through the pod. */
let other: string;
let db: Database;
let app: FastifyInstance;
let turns: StartedTurn[];
let published: string[];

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

/** A commit made by someone else, pushed to a branch of GitHub from the other clone. */
function commitOnGitHub(branch: string, file: string, content: string, message: string): string {
  git(other, 'fetch', '-q', 'origin');
  git(other, 'checkout', '-q', '-B', 'work', `origin/${branch}`);
  writeFileSync(join(other, file), content);
  git(other, 'add', '-A');
  git(other, 'commit', '-q', '-m', message);
  git(other, 'push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
  return git(other, 'rev-parse', 'HEAD');
}

function commitHere(file: string, content: string, message: string): string {
  writeFileSync(join(dir, file), content);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', message);
  return git(dir, 'rev-parse', 'HEAD');
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'devpod-gitops-test-'));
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

  turns = [];
  published = [];
  app = buildApp({
    auth: openAccess,
    projects,
    changes: createProjectChanges({
      db,
      paths: createProjectPaths(join(root, 'p')),
      queue: new TurnQueue(),
      vault,
      author: { name: 'DevPod', email: 'devpod@test' },
      onPublished: (_projectId, commit) => published.push(commit),
      startTurn: (_projectId, title, prompt, afterTurn, provider) => {
        turns.push({ title, prompt, provider, afterTurn });
        return 's-git';
      },
    }),
  });
});

afterEach(async () => {
  await app.close();
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const base = () =>
  (db.prepare("SELECT base_commit FROM projects WHERE id = 'p1'").get() as { base_commit: string })
    .base_commit;

const status = async () => {
  const res = await app.inject({ method: 'GET', url: '/api/projects/p1/git' });
  expect(res.statusCode).toBe(200);
  return gitStatusSchema.parse(res.json());
};

const post = (operation: GitOperation) =>
  app.inject({ method: 'POST', url: '/api/projects/p1/git', payload: operation });

const ok = async (operation: GitOperation) => {
  const res = await post(operation);
  expect(res.statusCode, res.body).toBe(200);
  return gitResultSchema.parse(res.json());
};

function allText(folder: string): string {
  let out = '';
  for (const entry of readdirSync(folder, { withFileTypes: true, recursive: true })) {
    const path = join(entry.parentPath, entry.name);
    if (entry.isFile() && statSync(path).size < 1_000_000) out += readFileSync(path, 'latin1');
  }
  return out;
}

describe('GET /api/projects/:id/git', () => {
  it('says where the folder is: branch, pending changes and branches', async () => {
    const result = await status();
    expect(result).toMatchObject({
      repo: 'main',
      branch: 'main',
      previewBranch: 'preview',
      dirty: false,
      state: 'clean',
      stashes: 0,
      canUndoCommit: false,
    });
    expect(result.branches).toEqual([
      expect.objectContaining({ name: 'main', current: true, local: true, remote: true }),
      expect.objectContaining({ name: 'preview', current: false, local: false, remote: true }),
    ]);
    writeFileSync(join(dir, 'nuevo.txt'), 'x\n');
    expect((await status()).dirty).toBe(true);
  });

  it('counts the commits ahead and behind of GitHub', async () => {
    commitHere('b.txt', 'b\n', 'feat: b');
    const result = await status();
    expect(result.branches[0]).toMatchObject({ name: 'main', ahead: 1, behind: 0 });
    expect(result.canUndoCommit).toBe(true);
  });

  it('is not for a repo that is not in the project', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/projects/p1/git?repo=nope' });
    expect(res.statusCode).toBe(404);
  });
});

describe('fetch', () => {
  it('reads the branches of GitHub without moving the folder', async () => {
    const head = git(dir, 'rev-parse', 'HEAD');
    commitOnGitHub('preview', 'x.txt', 'x\n', 'feat: x');
    git(other, 'push', '-q', 'origin', 'HEAD:refs/heads/feature');
    const result = await ok({ op: 'fetch' });
    expect(result.lines[0]).toContain('ramas');
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(head);
    const names = (await status()).branches.map((b) => b.name);
    expect(names).toContain('feature');
    expect(allText(dir)).not.toContain(TOKEN);
    expect(git(dir, 'for-each-ref', 'refs/devpod')).toBe('');
  });

  it('forgets the branches that GitHub no longer has', async () => {
    git(other, 'push', '-q', 'origin', 'HEAD:refs/heads/feature');
    await ok({ op: 'fetch' });
    expect((await status()).branches.map((b) => b.name)).toContain('feature');
    git(remote, 'branch', '-q', '-D', 'feature');
    await ok({ op: 'fetch' });
    expect((await status()).branches.map((b) => b.name)).not.toContain('feature');
  });
});

describe('checkout and delete', () => {
  it('creates a branch and goes to it, from HEAD or from another one', async () => {
    await ok({ op: 'checkout', branch: 'feature-x', create: true });
    expect((await status()).branch).toBe('feature-x');
    await ok({ op: 'checkout', branch: 'main' });
    await ok({ op: 'checkout', branch: 'desde-preview', create: true, from: 'origin/preview' });
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(git(dir, 'rev-parse', 'origin/preview'));
    // The diff does not move with the branch: it is against the last publish.
    expect(base()).toBe(git(dir, 'rev-parse', 'origin/main'));
  });

  it('makes a local branch from one that is only on GitHub', async () => {
    commitOnGitHub('preview', 'p.txt', 'p\n', 'feat: p');
    await ok({ op: 'fetch' });
    const result = await ok({ op: 'checkout', branch: 'preview' });
    expect(result.lines[0]).toContain('desde la de GitHub');
    expect(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('preview');
    expect(existsSync(join(dir, 'p.txt'))).toBe(true);
    // No upstream is written in the folder's config.
    expect(readFileSync(join(dir, '.git', 'config'), 'utf8')).not.toContain('[branch "preview"]');
  });

  it('refuses with pending changes, with a taken name and with a bad one', async () => {
    writeFileSync(join(dir, 'a.txt'), 'cambiado\n');
    const dirty = await post({ op: 'checkout', branch: 'otra', create: true });
    expect(dirty.statusCode).toBe(409);
    expect(dirty.json()).toMatchObject({ error: 'dirty_tree' });
    git(dir, 'checkout', '-q', '--', 'a.txt');
    const taken = await post({ op: 'checkout', branch: 'main', create: true });
    expect(taken.json()).toMatchObject({ error: 'branch_exists' });
    for (const branch of ['--detach', 'a b', '../x', 'x..y']) {
      const bad = await post({ op: 'checkout', branch, create: true });
      expect(bad.statusCode, branch).toBe(400);
    }
    const missing = await post({ op: 'checkout', branch: 'no-existe' });
    expect(missing.json()).toMatchObject({ error: 'branch_not_found' });
  });

  it('deletes a merged branch, and asks before losing commits', async () => {
    await ok({ op: 'checkout', branch: 'tmp', create: true });
    commitHere('t.txt', 't\n', 'feat: t');
    await ok({ op: 'checkout', branch: 'main' });
    const unmerged = await post({ op: 'deleteBranch', branch: 'tmp' });
    expect(unmerged.statusCode).toBe(409);
    expect(unmerged.json()).toMatchObject({ error: 'not_merged' });
    await ok({ op: 'deleteBranch', branch: 'tmp', force: true });
    expect((await status()).branches.map((b) => b.name)).not.toContain('tmp');
    const current = await post({ op: 'deleteBranch', branch: 'main' });
    expect(current.json()).toMatchObject({ error: 'branch_is_current' });
  });
});

describe('push', () => {
  it('creates a branch on GitHub from the current one, with no token left in the folder', async () => {
    await ok({ op: 'checkout', branch: 'feature-x', create: true });
    const commit = commitHere('f.txt', 'f\n', 'feat: f');
    const result = await ok({ op: 'push' });
    expect(result.lines[0]).toContain('Se creó «feature-x» en GitHub');
    expect(git(remote, 'rev-parse', 'refs/heads/feature-x')).toBe(commit);
    expect(git(dir, 'rev-parse', 'refs/remotes/origin/feature-x')).toBe(commit);
    expect(git(dir, 'for-each-ref', 'refs/devpod')).toBe('');
    expect(allText(dir)).not.toContain(TOKEN);
    expect(published).toEqual([]);
  });

  it('pushes to another branch name, and tells that pending changes do not go', async () => {
    const commit = commitHere('f.txt', 'f\n', 'feat: f');
    writeFileSync(join(dir, 'sin-commit.txt'), 'x\n');
    const result = await ok({ op: 'push', branch: 'otro-nombre' });
    expect(git(remote, 'rev-parse', 'refs/heads/otro-nombre')).toBe(commit);
    expect(result.lines.join(' ')).toContain('Los cambios sin commit no se suben');
  });

  it('does not push what is not a fast-forward, unless it is forced', async () => {
    commitOnGitHub('main', 'x.txt', 'otro\n', 'feat: otro');
    commitHere('b.txt', 'b\n', 'feat: b');
    const rejected = await post({ op: 'push' });
    expect(rejected.statusCode).toBe(409);
    expect(rejected.json()).toMatchObject({ error: 'push_diverged' });

    // GitHub's branch was never read here: forcing would be blind.
    const blind = await post({ op: 'push', force: true });
    expect(blind.json()).toMatchObject({ error: 'push_stale' });

    await ok({ op: 'fetch' });
    const mine = git(dir, 'rev-parse', 'HEAD');
    const forced = await ok({ op: 'push', force: true });
    expect(forced.lines[0]).toContain('forzado');
    expect(git(remote, 'rev-parse', 'refs/heads/main')).toBe(mine);
  });

  it('does not overwrite what someone pushed after the last read', async () => {
    await ok({ op: 'fetch' });
    commitHere('b.txt', 'b\n', 'feat: b');
    commitOnGitHub('main', 'x.txt', 'otro\n', 'feat: otro');
    const theirs = git(remote, 'rev-parse', 'refs/heads/main');
    const res = await post({ op: 'push', force: true });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'push_stale' });
    expect(git(remote, 'rev-parse', 'refs/heads/main')).toBe(theirs);
  });

  it('on the preview branch it moves the diff base and starts the deploy', async () => {
    await ok({ op: 'checkout', branch: 'feature-y', create: true, from: 'origin/preview' });
    const commit = commitHere('y.txt', 'y\n', 'feat: y');
    const result = await ok({ op: 'push', branch: 'preview' });
    expect(result.lines.join(' ')).toContain('rama de preview');
    expect(base()).toBe(commit);
    expect(published).toEqual([commit]);
    const history = (await app.inject({ method: 'GET', url: '/api/projects/p1/publishes' })).json();
    expect(history[0]).toMatchObject({ branch: 'preview', commit, status: 'pushed' });
  });
});

describe('pull', () => {
  it('brings another branch of GitHub into the current one without touching the base', async () => {
    const upstream = commitOnGitHub('main', 'm.txt', 'm\n', 'feat: m');
    const before = base();
    const result = await ok({ op: 'pull', branch: 'main', mode: 'merge' });
    expect(result.repos?.[0]).toMatchObject({ status: 'fast_forwarded', branch: 'main' });
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(upstream);
    // Only the preview branch moves the base.
    expect(base()).toBe(before);
  });

  it('with a rebase, puts the local commits on top and keeps the history straight', async () => {
    const upstream = commitOnGitHub('preview', 'g.txt', 'github\n', 'feat: github');
    commitHere('l.txt', 'local\n', 'feat: local');
    const result = await ok({ op: 'pull', mode: 'rebase' });
    expect(result.repos?.[0]).toMatchObject({ status: 'rebased', upstream, behind: 1 });
    expect(result.sessionId).toBeNull();
    expect(turns).toEqual([]);
    expect(git(dir, 'rev-parse', 'HEAD~1')).toBe(upstream);
    expect(git(dir, 'log', '--merges', '--format=%h')).toBe('');
    expect(base()).toBe(upstream);
    expect(result.diff.files.map((f) => f.path)).toEqual(['l.txt']);
  });

  it('with a rebase that has conflicts, leaves it open and asks the chosen AI to finish it', async () => {
    const upstream = commitOnGitHub('preview', 'a.txt', 'UNO\ndos\ntres\n', 'fix: mayúsculas');
    commitHere('a.txt', 'uno cambiado\ndos\ntres\n', 'feat: lo mío');
    const result = await ok({ op: 'pull', mode: 'rebase', provider: 'cursor' });
    expect(result.repos?.[0]).toMatchObject({ status: 'needs_merge', upstream });
    expect(result.sessionId).toBe('s-git');
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ title: 'Rebase con conflictos', provider: 'cursor' });
    expect(turns[0]?.prompt).toContain('GIT_EDITOR=true git rebase --continue');
    expect(turns[0]?.prompt).toContain('origin/preview');
    expect((await status()).state).toBe('rebasing');

    // The AI's turn: it solves the conflict and continues.
    writeFileSync(join(dir, 'a.txt'), 'UNO cambiado\ndos\ntres\n');
    git(dir, 'add', 'a.txt');
    execFileSync('git', ['rebase', '--continue'], {
      cwd: dir,
      env: {
        PATH: process.env['PATH'],
        GIT_EDITOR: 'true',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_AUTHOR_NAME: 'claude',
        GIT_AUTHOR_EMAIL: 'c@c',
        GIT_COMMITTER_NAME: 'claude',
        GIT_COMMITTER_EMAIL: 'c@c',
      },
    });
    await turns[0]?.afterTurn();
    expect(base()).toBe(upstream);
    expect((await status()).state).toBe('clean');
  });

  it('does not move the base while the rebase is still open', async () => {
    commitOnGitHub('preview', 'a.txt', 'UNO\ndos\ntres\n', 'fix: mayúsculas');
    commitHere('a.txt', 'uno cambiado\ndos\ntres\n', 'feat: lo mío');
    const before = base();
    await ok({ op: 'pull', mode: 'rebase' });
    await turns[0]?.afterTurn();
    expect(base()).toBe(before);
  });

  it('a rebase needs a quiet folder, and says so before reading GitHub', async () => {
    commitOnGitHub('preview', 'g.txt', 'g\n', 'feat: g');
    writeFileSync(join(dir, 'a.txt'), 'pendiente\n');
    const res = await post({ op: 'pull', mode: 'rebase' });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'dirty_tree' });
    // Nothing was read from GitHub: the folder does not know the new commit.
    expect(git(dir, 'rev-parse', 'origin/preview')).not.toBe(git(remote, 'rev-parse', 'preview'));
  });
});

describe('rebase onto another branch', () => {
  it('puts the current branch on top of a local one', async () => {
    await ok({ op: 'checkout', branch: 'feature-x', create: true });
    const mine = commitHere('f.txt', 'f\n', 'feat: f');
    await ok({ op: 'checkout', branch: 'main' });
    const main = commitHere('m.txt', 'm\n', 'feat: m');
    await ok({ op: 'checkout', branch: 'feature-x' });
    const result = await ok({ op: 'rebase', onto: 'main' });
    expect(result.lines[0]).toContain('quedó encima de «main»');
    expect(git(dir, 'rev-parse', 'HEAD~1')).toBe(main);
    expect(git(dir, 'rev-parse', 'HEAD')).not.toBe(mine);
    const again = await ok({ op: 'rebase', onto: 'main' });
    expect(again.lines[0]).toContain('ya está encima');
  });

  it('on conflicts, opens a conversation for the provider it was given', async () => {
    await ok({ op: 'checkout', branch: 'feature-x', create: true });
    commitHere('a.txt', 'uno\ndos\ntres\ncuatro\n', 'feat: cuatro');
    await ok({ op: 'checkout', branch: 'main' });
    commitHere('a.txt', 'uno\ndos\ntres\nCINCO\n', 'feat: cinco');
    await ok({ op: 'checkout', branch: 'feature-x' });
    const result = await ok({ op: 'rebase', onto: 'main', provider: 'cursor' });
    expect(result.sessionId).toBe('s-git');
    expect(turns[0]).toMatchObject({ title: 'Rebase con conflictos', provider: 'cursor' });
    expect(turns[0]?.prompt).toContain('`feature-x` sobre `main`');
    // A second operation does not start over a half done rebase.
    const busy = await post({ op: 'checkout', branch: 'main' });
    expect(busy.json()).toMatchObject({ error: 'operation_in_progress' });
  });

  it('rejects a branch that does not exist', async () => {
    const res = await post({ op: 'rebase', onto: 'nada' });
    expect(res.json()).toMatchObject({ error: 'branch_not_found' });
  });
});

describe('stash and undo', () => {
  it('saves the pending changes aside and brings them back', async () => {
    const nothing = await post({ op: 'stash', action: 'push' });
    expect(nothing.json()).toMatchObject({ error: 'nothing_to_stash' });
    writeFileSync(join(dir, 'a.txt'), 'cambio\n');
    writeFileSync(join(dir, 'nuevo.txt'), 'nuevo\n');
    await ok({ op: 'stash', action: 'push' });
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('uno\ndos\ntres\n');
    expect(existsSync(join(dir, 'nuevo.txt'))).toBe(false);
    const saved = await status();
    expect(saved).toMatchObject({ stashes: 1, dirty: false });
    // A branch can be left and the changes wait.
    await ok({ op: 'checkout', branch: 'otra', create: true });
    await ok({ op: 'stash', action: 'pop' });
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('cambio\n');
    expect(existsSync(join(dir, 'nuevo.txt'))).toBe(true);
    expect((await status()).stashes).toBe(0);
    const empty = await post({ op: 'stash', action: 'pop' });
    expect(empty.json()).toMatchObject({ error: 'no_stash' });
  });

  it('keeps the changes saved when they clash with the branch', async () => {
    writeFileSync(join(dir, 'a.txt'), 'guardado\ndos\ntres\n');
    await ok({ op: 'stash', action: 'push' });
    commitHere('a.txt', 'distinto\ndos\ntres\n', 'feat: distinto');
    const res = await post({ op: 'stash', action: 'pop' });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'stash_conflict' });
    const after = await status();
    expect(after).toMatchObject({ stashes: 1, dirty: false });
  });

  it('undoes the last commit keeping its changes, but not one that is on GitHub', async () => {
    const onGitHub = await post({ op: 'undoCommit' });
    expect(onGitHub.json()).toMatchObject({ error: 'nothing_to_undo' });
    const first = git(dir, 'rev-parse', 'HEAD');
    commitHere('b.txt', 'b\n', 'feat: b');
    const result = await ok({ op: 'undoCommit' });
    expect(result.diff.files.map((f) => f.path)).toEqual(['b.txt']);
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(first);
    expect(git(dir, 'status', '--porcelain')).toContain('b.txt');

    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'feat: b');
    await ok({ op: 'push' });
    const pushed = await post({ op: 'undoCommit' });
    expect(pushed.json()).toMatchObject({ error: 'already_pushed' });
  });
});

describe('the menu and the turns', () => {
  it('asks for a valid operation', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/projects/p1/git',
      payload: { op: 'reset-hard' },
    });
    expect(res.statusCode).toBe(400);
  });
});
