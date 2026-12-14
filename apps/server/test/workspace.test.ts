import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import BetterSqlite3, { type Database } from 'better-sqlite3';
import {
  diffSummarySchema,
  MAIN_REPO_ID,
  projectDtoSchema,
  publishRecordSchema,
  publishResultSchema,
} from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TurnQueue } from '../src/agent/queue.js';
import { buildApp } from '../src/app.js';
import { GitHubError, type GitHubClient } from '../src/credentials/github.js';
import { Vault } from '../src/credentials/vault.js';
import { migrate } from '../src/db/migrate.js';
import { bootstrapProject, cloneRepo, type GraphifyRunner } from '../src/projects/bootstrap.js';
import { createProjectChanges } from '../src/projects/changes.js';
import { createProjectPaths } from '../src/projects/paths.js';
import { createRepoService, type RepoService } from '../src/projects/repoService.js';
import { createProjectService, type ProjectService } from '../src/projects/service.js';
import {
  folderFromRepoUrl,
  GRAPHIFY_IGNORE_FILE,
  WORKSPACE_RULES_FILE,
  workspaceRules,
} from '../src/projects/workspace.js';
import { openAccess } from './helpers/auth.js';

const TOKEN = 'github_pat_11WORKSPACEPRINCIPAL000000';
const WEB_TOKEN = 'github_pat_11WORKSPACEWEB0000000000000';
const author = { name: 'DevPod Test', email: 'devpod@test' };
const vault = new Vault(randomBytes(32));

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();

let base: string;
let db: Database;
let queue: TurnQueue;
let graphifyCalls: string[];
let projects: ProjectService;
let repos: RepoService;
let pushDenied: Set<string>;

/** A bare remote at <base>/<name>.git with one commit, or empty. */
function remote(name: string, files: Record<string, string> | null): void {
  const bare = join(base, `${name}.git`);
  if (!files) {
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
    return;
  }
  const seed = join(base, `seed-${name}`);
  mkdirSync(seed, { recursive: true });
  git(seed, 'init', '-q', '-b', 'main');
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(seed, path, '..'), { recursive: true });
    writeFileSync(join(seed, path), text);
  }
  git(seed, 'add', '.');
  git(seed, 'commit', '-q', '-m', 'feat: code');
  execFileSync('git', ['clone', '-q', '--bare', seed, bare]);
}

/** https://github.com/acme/<name>.git -> the local bare remote. */
const local = (cloneUrl: string): string =>
  join(
    base,
    `${cloneUrl
      .split('/')
      .at(-1)
      ?.replace(/\.git$/, '')}.git`,
  );

const fakeGraphify: GraphifyRunner = async (args, cwd) => {
  graphifyCalls.push(`${args.join(' ')} @ ${cwd.replace(base, '')}`);
  if (args[0] === 'install') {
    mkdirSync(join(cwd, '.claude', 'skills', 'graphify'), { recursive: true });
    writeFileSync(join(cwd, '.claude', 'skills', 'graphify', 'SKILL.md'), '# graphify\n');
  }
};

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'devpod-workspace-'));
  mkdirSync(join(base, 'projects'));
  remote('api', { 'src/server.ts': 'export const api = 1;\n' });
  remote('web', { 'src/app.ts': 'export const web = 1;\n' });
  remote('docs', null);
  db = new BetterSqlite3(':memory:');
  db.pragma('foreign_keys = ON');
  migrate(db);
  queue = new TurnQueue();
  graphifyCalls = [];
  pushDenied = new Set();
  const paths = createProjectPaths(join(base, 'projects'));
  const github: GitHubClient = {
    verifyPushAccess: async (repo, token) => {
      if (pushDenied.has(`${repo.name}:${token}`)) {
        throw new GitHubError('no_push_permission', 'no push');
      }
      return { defaultBranch: 'main', private: true };
    },
  };
  repos = createRepoService({
    db,
    vault,
    paths,
    author,
    github,
    queue,
    graphify: fakeGraphify,
    clone: (input) => cloneRepo({ ...input, cloneUrl: local(input.cloneUrl) }),
  });
  projects = createProjectService({
    db,
    vault,
    paths,
    github,
    author,
    queue,
    workspace: repos.workspace,
    bootstrap: (input) =>
      bootstrapProject({ ...input, cloneUrl: local(input.cloneUrl) }, fakeGraphify),
  });
});

afterEach(() => {
  db.close();
  rmSync(base, { recursive: true, force: true });
});

const dirOf = (slug: string) => join(base, 'projects', slug);
const idle = () => queue.enqueue('p', async () => undefined).promise;
const settle = async (projectId: string) => {
  await queue.enqueue(projectId, async () => undefined).promise;
};

async function createApiWeb(): Promise<string> {
  const { project, ready } = await projects.create({
    name: 'Tienda',
    repoUrl: 'https://github.com/acme/api',
    token: TOKEN,
    repoRole: 'backend',
    repos: [{ repoUrl: 'https://github.com/acme/web', role: 'frontend', token: WEB_TOKEN }],
  });
  expect(project.status).toBe('creating');
  expect(project.repos.map((r) => [r.path, r.status])).toEqual([
    ['', 'creating'],
    ['web', 'creating'],
  ]);
  const done = await ready;
  expect(done.status).toBe('ready');
  return done.id;
}

describe('workspace files', () => {
  it('names folders after the repo and describes every repo to Claude', () => {
    expect(folderFromRepoUrl('https://github.com/acme/Mi_Web.git')).toBe('mi-web');
    const text = workspaceRules('Tienda', [
      {
        id: MAIN_REPO_ID,
        principal: true,
        path: '',
        repoUrl: 'https://github.com/acme/api.git',
        role: 'backend',
        previewBranch: 'preview',
        coolifyAppUuid: null,
        baseCommit: null,
        status: 'ready',
        statusDetail: null,
      },
      {
        id: 'r1',
        principal: false,
        path: 'web',
        repoUrl: 'https://github.com/acme/web.git',
        role: 'frontend',
        previewBranch: 'staging',
        coolifyAppUuid: null,
        baseCommit: null,
        status: 'ready',
        statusDetail: null,
      },
    ]);
    expect(text).toContain('| `.` (this folder, principal repo) | backend | github.com/acme/api |');
    expect(text).toContain('| `web/` | frontend | github.com/acme/web | `staging` |');
    expect(text).toContain('cd web && git status');
    expect(text).toContain('Never push');
  });
});

describe('a project with front and backend', () => {
  it('clones both, keeps the principal clean and gives Claude one context and one graph', async () => {
    const id = await createApiWeb();
    const dir = dirOf('tienda');
    const project = projectDtoSchema.parse(projects.get(id));
    expect(project.repos).toMatchObject([
      { id: MAIN_REPO_ID, principal: true, path: '', role: 'backend', status: 'ready' },
      {
        principal: false,
        path: 'web',
        role: 'frontend',
        status: 'ready',
        previewBranch: 'preview',
      },
    ]);
    expect(readFileSync(join(dir, 'web', 'src', 'app.ts'), 'utf8')).toContain('web = 1');
    expect(readFileSync(join(dir, 'src', 'server.ts'), 'utf8')).toContain('api = 1');
    // For the principal's git the other repo, the rules and the graph ignore do not exist.
    expect(git(dir, 'status', '--porcelain')).toBe('');
    expect(git(join(dir, 'web'), 'status', '--porcelain')).toBe('');
    const exclude = readFileSync(join(dir, '.git', 'info', 'exclude'), 'utf8');
    for (const line of ['/web/', `/${WORKSPACE_RULES_FILE}`, `/${GRAPHIFY_IGNORE_FILE}`]) {
      expect(exclude).toContain(line);
    }
    expect(readFileSync(join(dir, WORKSPACE_RULES_FILE), 'utf8')).toContain(
      '| `web/` | frontend |',
    );
    expect(readFileSync(join(dir, GRAPHIFY_IGNORE_FILE), 'utf8')).toContain('!/web/');
    // The single graph is rebuilt at the principal after the extra repo is in.
    expect(graphifyCalls.at(-1)).toBe('update . @ /projects/tienda');
    // Each repo has its own token; none is in a clone.
    const store = repos.workspace.store;
    expect(store.token(id, MAIN_REPO_ID)).toBe(TOKEN);
    expect(store.token(id, project.repos[1]?.id ?? '')).toBe(WEB_TOKEN);
    expect(readFileSync(join(dir, 'web', '.git', 'config'), 'utf8')).not.toContain(WEB_TOKEN);
    expect(store.list(id)[1]?.baseCommit).toBe(git(join(dir, 'web'), 'rev-parse', 'HEAD'));
  });

  it('checks every extra repo before creating anything', async () => {
    const app = buildApp({ auth: openAccess, projects, repos });
    const post = (extra: object) =>
      app.inject({
        method: 'POST',
        url: '/api/projects',
        payload: {
          name: 'Tienda',
          repoUrl: 'https://github.com/acme/api',
          token: TOKEN,
          repos: [extra],
        },
      });
    expect((await post({ repoUrl: 'https://github.com/acme/api.git' })).json()).toMatchObject({
      error: 'repo_duplicate',
      field: 'repos.0.repoUrl',
    });
    expect(
      (await post({ repoUrl: 'https://github.com/acme/web', folder: 'specs' })).json(),
    ).toMatchObject({
      error: 'folder_invalid',
      field: 'repos.0.folder',
    });
    pushDenied.add(`web:${TOKEN}`);
    // Without its own token the principal's is reused, and checked on that repo too.
    const denied = await post({ repoUrl: 'https://github.com/acme/web' });
    expect(denied.json()).toMatchObject({ error: 'no_push_permission', field: 'repos.0.token' });
    expect((await post({ repoUrl: 'https://gitlab.com/acme/web' })).json()).toMatchObject({
      field: 'repos.0.repoUrl',
    });
    expect(projects.list()).toEqual([]);
    expect(existsSync(dirOf('tienda'))).toBe(false);
    await app.close();
  });

  it('an extra repo that fails to clone stays in error; the project is ready', async () => {
    const { ready } = await projects.create({
      name: 'Tienda',
      repoUrl: 'https://github.com/acme/api',
      token: TOKEN,
      repos: [{ repoUrl: 'https://github.com/acme/nope' }],
    });
    const done = await ready;
    expect(done.status).toBe('ready');
    expect(done.repos[1]).toMatchObject({ path: 'nope', status: 'error' });
    expect(done.repos[1]?.statusDetail).not.toContain(TOKEN);
    expect(git(dirOf('tienda'), 'status', '--porcelain')).toBe('');
  });
});

describe('repos of a ready project', () => {
  it('adds, edits and removes a repo; the folder goes to the trash', async () => {
    const id = await createApiWeb();
    const dir = dirOf('tienda');
    const app = buildApp({ auth: openAccess, projects, repos });

    // An empty repo, reusing the principal's token.
    const added = await app.inject({
      method: 'POST',
      url: `/api/projects/${id}/repos`,
      payload: { repoUrl: 'https://github.com/acme/docs', role: 'other' },
    });
    expect(added.statusCode).toBe(202);
    expect(added.json()).toMatchObject({ path: 'docs', status: 'creating' });
    await settle(id);
    const docs = projects.get(id)?.repos[2];
    expect(docs).toMatchObject({ path: 'docs', status: 'ready' });
    expect(git(join(dir, 'docs'), 'log', '--format=%s')).toBe('chore: initial commit');
    expect(repos.workspace.store.token(id, docs?.id ?? '')).toBe(TOKEN);
    expect(readFileSync(join(dir, GRAPHIFY_IGNORE_FILE), 'utf8')).toContain('!/docs/');
    expect(git(dir, 'status', '--porcelain')).toBe('');

    // A folder the principal already has, a reserved one, the same repo twice.
    const again = (payload: object) =>
      app.inject({ method: 'POST', url: `/api/projects/${id}/repos`, payload });
    expect(
      (await again({ repoUrl: 'https://github.com/acme/other', folder: 'src' })).json(),
    ).toMatchObject({
      error: 'folder_taken',
      field: 'folder',
    });
    expect((await again({ repoUrl: 'https://github.com/acme/web' })).json()).toMatchObject({
      error: 'repo_duplicate',
    });

    // Edit: the map Claude reads follows.
    const webId = projects.get(id)?.repos[1]?.id ?? '';
    const edited = await app.inject({
      method: 'PATCH',
      url: `/api/projects/${id}/repos/${webId}`,
      payload: { previewBranch: 'staging', coolifyAppUuid: 'app-web' },
    });
    expect(edited.json()).toMatchObject({ previewBranch: 'staging', coolifyAppUuid: 'app-web' });
    await settle(id);
    expect(readFileSync(join(dir, WORKSPACE_RULES_FILE), 'utf8')).toContain('`staging`');

    // While a turn runs, nothing changes.
    let release!: () => void;
    const turn = queue.enqueue(id, () => new Promise<void>((resolve) => (release = resolve)));
    const busy = await app.inject({ method: 'DELETE', url: `/api/projects/${id}/repos/${webId}` });
    expect(busy.json()).toMatchObject({ error: 'project_busy' });
    release();
    await turn.promise;

    // Remove both extra repos: folders go to the trash, the workspace files go away.
    for (const repoId of [webId, docs?.id ?? '']) {
      const res = await app.inject({
        method: 'DELETE',
        url: `/api/projects/${id}/repos/${repoId}`,
      });
      expect(res.statusCode).toBe(204);
      await settle(id);
    }
    expect(projects.get(id)?.repos.map((r) => r.path)).toEqual(['']);
    expect(existsSync(join(dir, 'web'))).toBe(false);
    const trash = readdirSync(join(base, 'projects', '.trash', 'tienda'));
    expect(trash.map((name) => name.replace(/-\d+$/, '')).sort()).toEqual(['docs', 'web']);
    expect(existsSync(join(dir, WORKSPACE_RULES_FILE))).toBe(false);
    expect(existsSync(join(dir, GRAPHIFY_IGNORE_FILE))).toBe(false);
    expect(() => repos.workspace.store.token(id, webId)).toThrow();
    expect(git(dir, 'status', '--porcelain')).toBe('');
    // The folder name is free again.
    const back = await again({ repoUrl: 'https://github.com/acme/web' });
    expect(back.statusCode).toBe(202);
    await settle(id);
    await app.close();
    await idle();
  });

  it('a repo whose clone failed is deleted, partial folder and all', async () => {
    const { ready } = await projects.create({
      name: 'Tienda',
      repoUrl: 'https://github.com/acme/api',
      token: TOKEN,
      repos: [{ repoUrl: 'https://github.com/acme/nope' }],
    });
    const done = await ready;
    const failed = done.repos[1]?.id ?? '';
    await repos.remove(done.id, failed);
    expect(projects.get(done.id)?.repos).toHaveLength(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM project_repos').get()).toEqual({ n: 0 });
  });

  it('the principal role is edited with the project', async () => {
    const id = await createApiWeb();
    const updated = await projects.update(id, { repoRole: 'other' });
    expect(updated.repos[0]?.role).toBe('other');
  });
});

describe('changes and publish per repo (F5-04)', () => {
  const MESSAGE = 'feat: price on both sides';

  /** The project with its remotes pointing at the local bare repos, and its changes service. */
  async function setup() {
    const id = await createApiWeb();
    db.prepare('UPDATE projects SET repo_url = ? WHERE id = ?').run(join(base, 'api.git'), id);
    db.prepare('UPDATE project_repos SET repo_url = ? WHERE project_id = ?').run(
      join(base, 'web.git'),
      id,
    );
    const published: string[] = [];
    const changes = createProjectChanges({
      db,
      vault,
      author,
      queue,
      paths: createProjectPaths(join(base, 'projects')),
      onPublished: (_projectId, commit, repo) => published.push(`${repo}:${commit}`),
    });
    const webId = repos.workspace.store.list(id)[1]?.id ?? '';
    const dir = dirOf('tienda');
    writeFileSync(join(dir, 'src', 'server.ts'), 'export const api = 2;\n');
    writeFileSync(join(dir, 'web', 'src', 'price.ts'), 'export const price = 10;\n');
    return { id, webId, dir, changes, published };
  }

  /** The preview branch of a bare remote, or null. */
  const previewOf = (name: string): string | null => {
    try {
      return git(join(base, `${name}.git`), 'rev-parse', '--verify', '-q', 'refs/heads/preview');
    } catch {
      return null;
    }
  };

  it('measures each repo against its base and shows them together', async () => {
    const { id, webId, changes } = await setup();
    const summary = diffSummarySchema.parse(await changes.summary(id));
    expect(summary.files.map((f) => [f.path, f.repo, f.status])).toEqual([
      ['src/server.ts', undefined, 'modified'],
      ['web/src/price.ts', webId, 'added'],
    ]);
    expect(summary.repos?.map((r) => [r.repo, r.path, r.files])).toEqual([
      [MAIN_REPO_ID, '', 1],
      [webId, 'web', 1],
    ]);
    expect(summary.additions).toBe(2);
    const patch = await changes.file(id, 'web/src/price.ts');
    expect(patch.path).toBe('web/src/price.ts');
    expect(patch.patch).toContain('+export const price = 10;');
    await expect(changes.file(id, 'src/price.ts')).rejects.toMatchObject({
      code: 'file_not_changed',
    });
  });

  it('publishes both repos with the same message, each to its preview branch', async () => {
    const { id, webId, dir, changes, published } = await setup();
    const { version } = await changes.summary(id);
    const result = publishResultSchema.parse(
      await changes.publish(id, { version, message: MESSAGE }),
    );
    expect(result.repos?.map((r) => [r.repo, r.path, r.status, r.branch])).toEqual([
      [MAIN_REPO_ID, '', 'pushed', 'preview'],
      [webId, 'web', 'pushed', 'preview'],
    ]);
    expect(result.commit).toBe(previewOf('api'));
    expect(previewOf('web')).toBe(git(join(dir, 'web'), 'rev-parse', 'HEAD'));
    for (const name of ['api', 'web']) {
      expect(git(join(base, `${name}.git`), 'log', '-1', '--format=%s', 'preview')).toBe(MESSAGE);
    }
    // The other repo never entered the principal's commit.
    expect(git(dir, 'show', '--name-only', '--format=', 'HEAD')).toBe('src/server.ts');
    expect(published).toEqual([
      `${MAIN_REPO_ID}:${previewOf('api')}`,
      `${webId}:${previewOf('web')}`,
    ]);
    expect(result.diff.files).toEqual([]);
    const history = changes.history(id);
    expect(history.map((h) => [h.repo, h.repoPath, h.status, h.message])).toEqual(
      expect.arrayContaining([
        [MAIN_REPO_ID, '', 'pushed', MESSAGE],
        [webId, 'web', 'pushed', MESSAGE],
      ]),
    );
    expect(history.every((h) => publishRecordSchema.safeParse(h).success)).toBe(true);
  });

  it('pushes the feature branch of a Spec-Driven feature in every repo it publishes', async () => {
    const { id, dir, changes } = await setup();
    db.prepare(
      `INSERT INTO workflow_runs (id, project_id, feature_name, branch, phase, status)
       VALUES ('w1', ?, 'Precio', '001-precio', 'implement', 'awaiting_approval')`,
    ).run(id);
    await changes.publish(id, { version: (await changes.summary(id)).version, message: MESSAGE });
    for (const name of ['api', 'web']) {
      const bare = join(base, `${name}.git`);
      expect(git(bare, 'rev-parse', 'refs/heads/001-precio')).toBe(previewOf(name));
    }
    expect(previewOf('web')).toBe(git(join(dir, 'web'), 'rev-parse', 'HEAD'));
  });

  it('a repo that fails does not undo the other; the retry takes only what is left', async () => {
    const { id, webId, dir, changes } = await setup();
    // Someone else moved web's preview branch on GitHub: its push must not be forced.
    const other = join(base, 'other-web');
    execFileSync('git', ['clone', '-q', join(base, 'web.git'), other]);
    writeFileSync(join(other, 'x.txt'), 'x\n');
    git(other, 'add', '.');
    git(other, 'commit', '-q', '-m', 'other');
    git(join(base, 'web.git'), 'fetch', '-q', other, 'HEAD:refs/heads/preview');

    const first = await changes.publish(id, {
      version: (await changes.summary(id)).version,
      message: MESSAGE,
    });
    expect(first.repos?.map((r) => [r.repo, r.status])).toEqual([
      [MAIN_REPO_ID, 'pushed'],
      [webId, 'failed'],
    ]);
    expect(first.repos?.[1]?.error).toContain('no se forzó');
    expect(git(join(base, 'api.git'), 'log', '-1', '--format=%s', 'preview')).toBe(MESSAGE);
    // Only web is left, with the commit already made in its folder.
    expect(first.diff.files.map((f) => f.path)).toEqual(['web/src/price.ts']);
    const webVersion = first.diff.repos?.[1]?.version ?? '';
    // Retrying only web: a single repo's failure is the answer, as before workspaces.
    await expect(
      changes.publish(id, { version: webVersion, message: MESSAGE, repo: webId }),
    ).rejects.toMatchObject({ code: 'preview_diverged' });
    git(join(base, 'web.git'), 'update-ref', '-d', 'refs/heads/preview');
    const retry = await changes.publish(id, {
      version: webVersion,
      message: MESSAGE,
      repo: webId,
    });
    expect(retry.repos?.map((r) => [r.repo, r.status])).toEqual([[webId, 'pushed']]);
    expect(previewOf('web')).toBe(git(join(dir, 'web'), 'rev-parse', 'HEAD'));
    expect(
      changes
        .history(id)
        .filter((h) => h.repo === webId)
        .map((h) => h.status),
    ).toEqual(['pushed', 'failed', 'failed']);
  });

  it('discards one repo only, if it is still what was reviewed', async () => {
    const { id, webId, dir, changes } = await setup();
    const before = await changes.summary(id);
    const webVersion = before.repos?.[1]?.version ?? '';
    await expect(changes.discard(id, before.version, webId)).rejects.toMatchObject({
      code: 'changed_since_review',
    });
    await expect(changes.discard(id, webVersion, 'nope')).rejects.toMatchObject({
      code: 'repo_not_found',
    });
    const after = await changes.discard(id, webVersion, webId);
    expect(after.files.map((f) => f.path)).toEqual(['src/server.ts']);
    expect(existsSync(join(dir, 'web', 'src', 'price.ts'))).toBe(false);
    // Discarding the principal keeps the other repos' folders (they are ignored, not removed).
    const all = await changes.discard(id, after.version);
    expect(all.files).toEqual([]);
    expect(readFileSync(join(dir, 'web', 'src', 'app.ts'), 'utf8')).toContain('web = 1');
    expect(existsSync(join(dir, WORKSPACE_RULES_FILE))).toBe(true);
  });

  it('refuses to publish a principal that tracks another repo folder', async () => {
    const { id, dir, changes } = await setup();
    await changes.discard(id, (await changes.summary(id)).version);
    // Claude forced the other repo into the principal's index: a gitlink.
    git(dir, 'add', '-f', 'web');
    const summary = await changes.summary(id);
    expect(summary.files.map((f) => f.path)).toEqual(['web']);
    await expect(
      changes.publish(id, { version: summary.version, message: MESSAGE }),
    ).rejects.toMatchObject({ code: 'nested_repo' });
    expect(previewOf('api')).toBeNull();
    expect(changes.history(id)[0]?.error).toContain('git rm --cached');
  });

  it('a project with one repo keeps the summary it had', async () => {
    const { project, ready } = await projects.create({
      name: 'Solo',
      repoUrl: 'https://github.com/acme/api',
      token: TOKEN,
    });
    await ready;
    const changes = createProjectChanges({
      db,
      queue,
      paths: createProjectPaths(join(base, 'projects')),
    });
    writeFileSync(join(dirOf('solo'), 'src', 'server.ts'), 'export const api = 3;\n');
    const summary = await changes.summary(project.id);
    expect(summary.repos).toBeUndefined();
    expect(summary.files[0]).not.toHaveProperty('repo');
  });
});
