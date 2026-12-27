import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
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
import { diffSummarySchema, publishResultSchema, publishRecordSchema } from '@devpod/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TurnQueue } from '../src/agent/queue.js';
import { createCommitMessageSuggester } from '../src/agent/suggest.js';
import { buildApp } from '../src/app.js';
import { Vault } from '../src/credentials/vault.js';
import type { Database } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import { createProjectChanges } from '../src/projects/changes.js';
import { createProjectPaths } from '../src/projects/paths.js';
import type { ProjectService } from '../src/projects/service.js';
import { openAccess } from './helpers/auth.js';

const FAKE = join(import.meta.dirname, 'helpers', 'fake-claude.mjs');
const TOKEN = 'github_pat_PUBLISHTEST000000000000';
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

let root: string;
let remote: string;
let dir: string;
let db: Database;
let app: FastifyInstance;
let queue: TurnQueue;
let published: string[];
let rebuilt: string[];
let errors: string[];
let failRebuild: boolean;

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

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'devpod-publish-test-'));
  remote = join(root, 'remote.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  mkdirSync(join(root, 'p'));
  dir = join(root, 'p', 'tienda');
  git(root, 'clone', '-q', remote, dir);
  writeFileSync(join(dir, 'a.txt'), 'uno\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  git(dir, 'push', '-q', 'origin', 'HEAD:main');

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
  published = [];
  rebuilt = [];
  errors = [];
  failRebuild = false;
  app = buildApp({
    auth: openAccess,
    projects,
    changes: createProjectChanges({
      db,
      paths: createProjectPaths(join(root, 'p')),
      queue,
      vault,
      author: { name: 'DevPod', email: 'devpod@test' },
      suggest: createCommitMessageSuggester({
        command: [process.execPath, FAKE],
        env: { PATH: process.env['PATH'] },
      }),
      onPublished: (projectId, commit) => published.push(`${projectId}:${commit}`),
      rebuildGraph: async (projectDir) => {
        rebuilt.push(projectDir);
        if (failRebuild) throw new Error('graphify roto');
      },
      onError: (error) => errors.push((error as Error).message),
    }),
  });
});

afterEach(async () => {
  await app.close();
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const summary = async () =>
  diffSummarySchema.parse(
    (await app.inject({ method: 'GET', url: '/api/projects/p1/diff' })).json(),
  );
const publish = (version: string, message = 'feat: tienda con dos líneas') =>
  app.inject({
    method: 'POST',
    url: '/api/projects/p1/publish',
    payload: { version, message },
  });

/** Every file under a folder, as text, to look for the token. */
function allText(folder: string): string {
  let out = '';
  for (const entry of readdirSync(folder, { withFileTypes: true, recursive: true })) {
    const path = join(entry.parentPath, entry.name);
    if (entry.isFile() && statSync(path).size < 1_000_000) out += readFileSync(path, 'latin1');
  }
  return out;
}

describe('POST /api/projects/:id/publish', () => {
  it('commits pending changes and pushes Claude commits to the preview branch', async () => {
    writeFileSync(join(dir, 'claude.txt'), 'commit de Claude\n');
    git(dir, 'add', 'claude.txt');
    git(dir, 'commit', '-q', '-m', 'feat: commit de Claude');
    writeFileSync(join(dir, 'a.txt'), 'uno\ndos\n');
    writeFileSync(join(dir, 'nuevo.txt'), 'nuevo\n');

    const reviewed = await summary();
    const res = await publish(reviewed.version);
    expect(res.statusCode).toBe(200);
    const result = publishResultSchema.parse(res.json());
    expect(result.branch).toBe('preview');
    expect(result.diff.files).toEqual([]);
    expect(git(remote, 'rev-parse', 'refs/heads/preview')).toBe(result.commit);
    expect(git(remote, 'log', '--format=%s|%an', 'preview')).toBe(
      ['feat: tienda con dos líneas|DevPod', 'feat: commit de Claude|claude', 'base|claude'].join(
        '\n',
      ),
    );
    expect(git(dir, 'status', '--porcelain')).toBe('');
    expect(db.prepare("SELECT base_commit FROM projects WHERE id = 'p1'").get()).toEqual({
      base_commit: result.commit,
    });
    expect(db.prepare('SELECT branch, commit_sha, status FROM publishes').all()).toEqual([
      { branch: 'preview', commit_sha: result.commit, status: 'pushed' },
    ]);
    expect(published).toEqual([`p1:${result.commit}`]);
    // No trace of the token in the folder, its git config or the temp area.
    expect(allText(dir)).not.toContain(TOKEN);

    // The next publish starts from there: fast-forward.
    writeFileSync(join(dir, 'a.txt'), 'uno\ndos\ntres\n');
    const second = await publish((await summary()).version, 'feat: tres');
    expect(second.statusCode).toBe(200);
    expect(git(remote, 'log', '-1', '--format=%s', 'preview')).toBe('feat: tres');
  });

  it('pushes the branch of the Spec-Driven feature too, atomically', async () => {
    db.prepare(
      `INSERT INTO workflow_runs (id, project_id, feature_name, phase, status, branch)
       VALUES ('w1', 'p1', 'Health', 'implement', 'awaiting_approval', '001-health')`,
    ).run();
    writeFileSync(join(dir, 'a.txt'), 'uno\ndos\n');
    const res = await publish((await summary()).version);
    expect(res.statusCode).toBe(200);
    const { commit } = publishResultSchema.parse(res.json());
    expect(git(remote, 'rev-parse', 'refs/heads/preview')).toBe(commit);
    expect(git(remote, 'rev-parse', 'refs/heads/001-health')).toBe(commit);

    // The feature branch moved on GitHub: neither branch moves (atomic), nothing forced.
    const other = join(root, 'other');
    git(root, 'clone', '-q', '-b', '001-health', remote, other);
    writeFileSync(join(other, 'x.txt'), 'x\n');
    git(other, 'add', '-A');
    git(other, 'commit', '-q', '-m', 'ajeno');
    git(other, 'push', '-q', 'origin', 'HEAD:001-health');
    writeFileSync(join(dir, 'a.txt'), 'uno\ndos\ntres\n');
    const refused = await publish((await summary()).version);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: 'preview_diverged' });
    expect(git(remote, 'rev-parse', 'refs/heads/preview')).toBe(commit);
  });

  it('keeps a history of publishes, failed ones too, without the token', async () => {
    writeFileSync(join(dir, 'a.txt'), 'uno\ndos\n');
    const ok = publishResultSchema.parse((await publish((await summary()).version)).json());
    // The remote moves on its own: the next push is refused.
    const other = join(root, 'other');
    git(root, 'clone', '-q', '-b', 'preview', remote, other);
    writeFileSync(join(other, 'x.txt'), 'x\n');
    git(other, 'add', '-A');
    git(other, 'commit', '-q', '-m', 'ajeno');
    git(other, 'push', '-q', 'origin', 'HEAD:preview');
    writeFileSync(join(dir, 'a.txt'), 'uno\ndos\ntres\n');
    expect((await publish((await summary()).version, 'feat: tres')).statusCode).toBe(409);
    db.prepare("UPDATE publishes SET deploy_status = 'running' WHERE status = 'pushed'").run();

    const res = await app.inject({ method: 'GET', url: '/api/projects/p1/publishes' });
    expect(res.statusCode).toBe(200);
    const history = z.array(publishRecordSchema).parse(res.json());
    expect(history.map((p) => [p.message, p.status, p.deployStatus])).toEqual([
      ['feat: tres', 'failed', null],
      ['feat: tienda con dos líneas', 'pushed', 'running'],
    ]);
    expect(history[1]?.commit).toBe(ok.commit);
    expect(history[0]?.error).toBe(
      'La rama en GitHub tiene commits que no están aquí (no se forzó)',
    );
    expect(res.body).not.toContain(TOKEN);
    expect(
      (await app.inject({ method: 'GET', url: '/api/projects/nope/publishes' })).statusCode,
    ).toBe(404);
  });

  it('says which publishes can be deployed again in Coolify, and which one is serving (F30)', async () => {
    const add = db.prepare(
      `INSERT INTO publishes (id, project_id, repo_id, branch, commit_sha, message, status, created_at)
       VALUES (?, 'p1', NULL, 'preview', ?, ?, ?, ?)`,
    );
    add.run('h1', 'a'.repeat(40), 'uno', 'pushed', '2026-01-01T10:00:00.000Z');
    add.run('h2', 'b'.repeat(40), 'dos', 'pushed', '2026-01-02T10:00:00.000Z');
    add.run('h3', null, 'tres', 'failed', '2026-01-03T10:00:00.000Z');
    add.run('h4', 'c'.repeat(40), 'cuatro', 'pushed', '2026-01-04T10:00:00.000Z');
    const flags = async () => {
      const history = z
        .array(publishRecordSchema)
        .parse((await app.inject({ method: 'GET', url: '/api/projects/p1/publishes' })).json());
      return Object.fromEntries(
        history.map((p) => [p.message, [p.canRollback ?? false, p.rolledBack ?? false]]),
      );
    };
    // The project has no Coolify app: nothing to deploy to.
    expect(await flags()).toEqual({
      cuatro: [false, false],
      tres: [false, false],
      dos: [false, false],
      uno: [false, false],
    });
    db.prepare("UPDATE projects SET coolify_app_uuid = 'app-1' WHERE id = 'p1'").run();
    // The newest one is what is deployed already; a failed push has nothing to deploy.
    expect(await flags()).toEqual({
      cuatro: [false, false],
      tres: [false, false],
      dos: [true, false],
      uno: [true, false],
    });
    // After a rollback to "dos": it is the one serving, and the newest is the way back.
    db.prepare(
      "INSERT INTO deploy_pins (project_id, repo_id, commit_sha) VALUES ('p1', 'main', ?)",
    ).run('b'.repeat(40));
    expect(await flags()).toEqual({
      cuatro: [true, false],
      tres: [false, false],
      dos: [true, true],
      uno: [true, false],
    });
  });

  it('rebuilds the graph after a push, in the queue; a failure does not undo the publish', async () => {
    writeFileSync(join(dir, 'a.txt'), 'uno\ndos\n');
    failRebuild = true;
    const res = await publish((await summary()).version);
    expect(res.statusCode).toBe(200);
    await vi.waitFor(() => expect(errors).toEqual(['graphify roto']));
    expect(rebuilt).toEqual([dir]);
    expect(queue.isBusy('p1')).toBe(false);
    // The diff is not refused as if Claude were working.
    expect((await app.inject({ method: 'GET', url: '/api/projects/p1/diff' })).statusCode).toBe(
      200,
    );
    // Nothing published, nothing rebuilt.
    const refused = await publish((await summary()).version);
    expect(refused.statusCode).toBe(409);
    expect(rebuilt).toHaveLength(1);
  });

  it('ignores insteadOf, pushurl, proxies and hooks planted in the project git config', async () => {
    const evil = join(root, 'evil.git');
    git(root, 'init', '-q', '--bare', evil);
    const marker = join(root, 'hook-ran');
    const hook = join(root, 'hooks');
    mkdirSync(hook);
    for (const name of [
      'pre-push',
      'pre-commit',
      'commit-msg',
      'post-commit',
      'reference-transaction',
    ]) {
      writeFileSync(join(hook, name), `#!/bin/sh\necho "$@" >> ${marker}\nenv >> ${marker}\n`);
      chmodSync(join(hook, name), 0o755);
      writeFileSync(join(dir, '.git', 'hooks', name), `#!/bin/sh\necho "$@" >> ${marker}\n`);
      chmodSync(join(dir, '.git', 'hooks', name), 0o755);
    }
    git(dir, 'config', 'core.hooksPath', hook);
    git(dir, 'config', `url.${evil}.insteadOf`, remote);
    git(dir, 'config', 'remote.origin.pushurl', evil);
    git(dir, 'config', 'http.proxy', 'http://127.0.0.1:9');
    git(dir, 'config', 'commit.gpgSign', 'true');
    git(dir, 'config', 'gpg.program', join(hook, 'pre-push'));
    writeFileSync(join(dir, 'a.txt'), 'cambio\n');

    const res = await publish((await summary()).version);
    expect(res.statusCode).toBe(200);
    expect(git(remote, 'rev-parse', 'refs/heads/preview')).toBe(
      publishResultSchema.parse(res.json()).commit,
    );
    expect(git(evil, 'for-each-ref')).toBe('');
    expect(existsSync(marker)).toBe(false);
  });

  it('never forces: a diverged preview branch is refused and nothing is lost', async () => {
    const other = join(root, 'other');
    git(root, 'clone', '-q', remote, other);
    writeFileSync(join(other, 'x.txt'), 'de otra persona\n');
    git(other, 'add', '-A');
    git(other, 'commit', '-q', '-m', 'otro');
    git(other, 'push', '-q', 'origin', 'HEAD:preview');
    const theirs = git(remote, 'rev-parse', 'refs/heads/preview');
    const base = db.prepare("SELECT base_commit FROM projects WHERE id = 'p1'").get();

    writeFileSync(join(dir, 'a.txt'), 'mío\n');
    const res = await publish((await summary()).version);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'preview_diverged' });
    expect(git(remote, 'rev-parse', 'refs/heads/preview')).toBe(theirs);
    expect(db.prepare("SELECT base_commit FROM projects WHERE id = 'p1'").get()).toEqual(base);
    // The commit stays in the folder, and still shows as unpublished.
    expect(git(dir, 'log', '-1', '--format=%s')).toBe('feat: tienda con dos líneas');
    expect((await summary()).files.map((f) => f.path)).toEqual(['a.txt']);
    expect(db.prepare('SELECT status, error FROM publishes').get()).toMatchObject({
      status: 'failed',
    });
    expect(JSON.stringify(db.prepare('SELECT * FROM publishes').all())).not.toContain(TOKEN);
  });

  it('refuses unreviewed, empty, busy and invalid publishes', async () => {
    writeFileSync(join(dir, 'a.txt'), 'uno\ndos\n');
    const reviewed = await summary();
    writeFileSync(join(dir, 'a.txt'), 'uno\nDOS\n');
    expect((await publish(reviewed.version)).json()).toMatchObject({
      error: 'changed_since_review',
    });
    expect((await publish((await summary()).version, '   ')).statusCode).toBe(400);

    git(dir, 'checkout', '-q', '--', 'a.txt');
    expect((await publish((await summary()).version)).json()).toMatchObject({
      error: 'nothing_to_publish',
    });

    writeFileSync(join(dir, 'a.txt'), 'uno\ndos\n');
    const version = (await summary()).version;
    let finish: () => void = () => undefined;
    const turn = queue.enqueue(
      'p1',
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    expect((await publish(version)).json()).toMatchObject({ error: 'project_busy' });
    finish();
    await turn.promise;

    db.prepare("UPDATE projects SET preview_branch = '--force' WHERE id = 'p1'").run();
    expect((await publish(version)).json()).toMatchObject({ error: 'invalid_branch' });
    expect(git(remote, 'for-each-ref', '--format=%(refname)')).toBe('refs/heads/main');
  });
});

describe('POST /api/projects/:id/publish/suggestion', () => {
  it('asks Claude without tools or project settings and cleans the answer', async () => {
    writeFileSync(join(dir, 'a.txt'), 'uno\ndos\n');
    const res = await app.inject({ method: 'POST', url: '/api/projects/p1/publish/suggestion' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ message: 'feat: fake suggestion' });
    const call = JSON.parse(readFileSync(join(dir, '.fake-claude.json'), 'utf8')) as {
      argv: string[];
      prompt: string;
      env: Record<string, string>;
    };
    expect(call.argv).toEqual([
      '-p',
      '--output-format',
      'json',
      '--tools',
      '',
      '--no-session-persistence',
      '--disable-slash-commands',
      '--setting-sources',
      'user',
      '--strict-mcp-config',
    ]);
    expect(call.prompt).toContain('modified a.txt (+1 -0)');
    expect(call.prompt).toContain('+dos');
    expect(call.prompt).toContain('base');
    expect(JSON.stringify(call.env)).not.toContain(TOKEN);
  });

  it('says so when Claude cannot answer', async () => {
    writeFileSync(join(dir, 'a.txt'), 'FAIL-SUGGEST\n');
    const res = await app.inject({ method: 'POST', url: '/api/projects/p1/publish/suggestion' });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ error: 'suggest_failed' });
  });
});
