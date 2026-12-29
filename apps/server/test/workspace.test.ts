import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TurnQueue } from '../src/agent/queue.js';
import { buildApp } from '../src/app.js';
import { GitHubError, type GitHubClient, type NewRepo } from '../src/credentials/github.js';
import type { RepoCreator } from '../src/credentials/ensureRepo.js';
import { Vault } from '../src/credentials/vault.js';
import { migrate } from '../src/db/migrate.js';
import { bootstrapProject, cloneRepo, type GraphifyRunner } from '../src/projects/bootstrap.js';
import { createProjectChanges } from '../src/projects/changes.js';
import { removeClaudeHistory } from '../src/projects/cleanup.js';
import { createProjectPaths } from '../src/projects/paths.js';
import type { SpecKitRunner } from '../src/workflows/speckit.js';
import { createRepoService, type RepoService } from '../src/projects/repoService.js';
import {
  createProjectService,
  type ProjectService,
  type PurgeInfo,
} from '../src/projects/service.js';
import {
  folderFromRepoUrl,
  pickPrincipalFolder,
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

let specifyCalls: string[];
let purged: PurgeInfo[];
/** Repos GitHub does not have (until they are created) and the ones that got created. */
let missingRepos: Set<string>;
let createdRepos: NewRepo[];
const fakeSpecify: SpecKitRunner = async (args, cwd) => {
  specifyCalls.push(`${args[0]} @ ${cwd.replace(base, '')}`);
  for (const file of [
    '.specify/templates/spec-template.md',
    '.claude/skills/speckit-specify/SKILL.md',
  ]) {
    mkdirSync(join(cwd, file, '..'), { recursive: true });
    writeFileSync(join(cwd, file), 'x\n');
  }
};

beforeEach(() => {
  specifyCalls = [];
  purged = [];
  missingRepos = new Set();
  createdRepos = [];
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
  const github: GitHubClient & RepoCreator = {
    account: async () => ({ login: 'acme', expiresAt: null }),
    createRepo: async (_token, repo) => {
      createdRepos.push(repo);
      missingRepos.delete(repo.name);
      remote(repo.name, null);
      return {
        fullName: `${repo.org ?? 'acme'}/${repo.name}`,
        url: '',
        private: repo.private,
        description: null,
      };
    },
    verifyPushAccess: async (repo, token) => {
      if (missingRepos.has(repo.name)) throw new GitHubError('repo_not_found', 'not found');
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
    specify: fakeSpecify,
    ensureRepo: { sleep: async () => undefined },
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
    ensureRepo: { sleep: async () => undefined },
    onPurge: async (info) => {
      purged.push(info);
    },
    bootstrap: (input) =>
      bootstrapProject({ ...input, cloneUrl: local(input.cloneUrl) }, fakeGraphify, fakeSpecify),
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
    ['api', 'creating'],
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
        path: 'api',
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
    expect(text).toContain('| `api/` | backend | github.com/acme/api | `preview` |');
    expect(text).toContain('This folder is not a git repository');
    expect(text).toContain('| `web/` | frontend | github.com/acme/web | `staging` |');
    expect(text).toContain('cd api && git status');
    expect(text).toContain('CLAUDE.md');
    expect(text).toContain('Never push');
  });
});

describe('a project with front and backend', () => {
  it('clones both side by side and gives Claude one context and one graph', async () => {
    const id = await createApiWeb();
    const dir = dirOf('tienda');
    const project = projectDtoSchema.parse(projects.get(id));
    expect(project.repos).toMatchObject([
      { id: MAIN_REPO_ID, principal: true, path: 'api', role: 'backend', status: 'ready' },
      {
        principal: false,
        path: 'web',
        role: 'frontend',
        status: 'ready',
        previewBranch: 'preview',
      },
    ]);
    expect(readFileSync(join(dir, 'web', 'src', 'app.ts'), 'utf8')).toContain('web = 1');
    expect(readFileSync(join(dir, 'api', 'src', 'server.ts'), 'utf8')).toContain('api = 1');
    // The project folder is not a repo: each repo is on its own, at the same level.
    expect(existsSync(join(dir, '.git'))).toBe(false);
    expect(git(join(dir, 'api'), 'rev-parse', '--show-toplevel')).toBe(join(dir, 'api'));
    expect(git(join(dir, 'web'), 'rev-parse', '--show-toplevel')).toBe(join(dir, 'web'));
    expect(git(join(dir, 'api'), 'status', '--porcelain')).toBe('');
    expect(git(join(dir, 'web'), 'status', '--porcelain')).toBe('');
    expect(existsSync(join(dir, '.graphifyignore'))).toBe(false);
    expect(existsSync(join(dir, 'api', '.graphifyignore'))).toBe(false);
    const rules = readFileSync(join(dir, WORKSPACE_RULES_FILE), 'utf8');
    expect(rules).toContain('| `web/` | frontend |');
    expect(rules).toContain('| `api/` | backend |');
    // The skill is installed in the project folder and the single graph is built there.
    expect(graphifyCalls).toContain('install --project --platform claude @ /projects/tienda');
    expect(graphifyCalls.at(-1)).toBe('update . @ /projects/tienda');
    // Each repo has its own token; none is in a clone.
    const store = repos.workspace.store;
    expect(store.token(id, MAIN_REPO_ID)).toBe(TOKEN);
    expect(store.token(id, project.repos[1]?.id ?? '')).toBe(WEB_TOKEN);
    expect(readFileSync(join(dir, 'web', '.git', 'config'), 'utf8')).not.toContain(WEB_TOKEN);
    expect(readFileSync(join(dir, 'api', '.git', 'config'), 'utf8')).not.toContain(TOKEN);
    expect(store.list(id)[1]?.baseCommit).toBe(git(join(dir, 'web'), 'rev-parse', 'HEAD'));
    expect(store.list(id)[0]?.baseCommit).toBe(git(join(dir, 'api'), 'rev-parse', 'HEAD'));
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
    expect(git(join(dirOf('tienda'), 'api'), 'status', '--porcelain')).toBe('');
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
    expect(readFileSync(join(dir, WORKSPACE_RULES_FILE), 'utf8')).toContain('| `docs/` |');
    expect(git(join(dir, 'api'), 'status', '--porcelain')).toBe('');

    // A folder another repo already has, a reserved one, the same repo twice.
    const again = (payload: object) =>
      app.inject({ method: 'POST', url: `/api/projects/${id}/repos`, payload });
    expect(
      (await again({ repoUrl: 'https://github.com/acme/other', folder: 'api' })).json(),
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

    // Remove both extra repos: the folders go to the trash. The project stays a folder of
    // repos, with its rules, even with a single repo left.
    for (const repoId of [webId, docs?.id ?? '']) {
      const res = await app.inject({
        method: 'DELETE',
        url: `/api/projects/${id}/repos/${repoId}`,
      });
      expect(res.statusCode).toBe(204);
      await settle(id);
    }
    expect(projects.get(id)?.repos.map((r) => r.path)).toEqual(['api']);
    expect(existsSync(join(dir, 'web'))).toBe(false);
    const trash = readdirSync(join(base, 'projects', '.trash', 'tienda'));
    expect(trash.map((name) => name.replace(/-\d+$/, '')).sort()).toEqual(['docs', 'web']);
    const rules = readFileSync(join(dir, WORKSPACE_RULES_FILE), 'utf8');
    expect(rules).toContain('| `api/` |');
    expect(rules).not.toContain('`web/`');
    expect(() => repos.workspace.store.token(id, webId)).toThrow();
    expect(git(join(dir, 'api'), 'status', '--porcelain')).toBe('');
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
    writeFileSync(join(dir, 'api', 'src', 'server.ts'), 'export const api = 2;\n');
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
      ['api/src/server.ts', MAIN_REPO_ID, 'modified'],
      ['web/src/price.ts', webId, 'added'],
    ]);
    expect(summary.repos?.map((r) => [r.repo, r.path, r.files])).toEqual([
      [MAIN_REPO_ID, 'api', 1],
      [webId, 'web', 1],
    ]);
    expect(summary.additions).toBe(2);
    const patch = await changes.file(id, 'web/src/price.ts');
    expect(patch.path).toBe('web/src/price.ts');
    expect(patch.patch).toContain('+export const price = 10;');
    await expect(changes.file(id, 'api/src/price.ts')).rejects.toMatchObject({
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
      [MAIN_REPO_ID, 'api', 'pushed', 'preview'],
      [webId, 'web', 'pushed', 'preview'],
    ]);
    expect(result.commit).toBe(previewOf('api'));
    expect(previewOf('web')).toBe(git(join(dir, 'web'), 'rev-parse', 'HEAD'));
    for (const name of ['api', 'web']) {
      expect(git(join(base, `${name}.git`), 'log', '-1', '--format=%s', 'preview')).toBe(MESSAGE);
    }
    // The other repo never entered this one's commit.
    expect(git(join(dir, 'api'), 'show', '--name-only', '--format=', 'HEAD')).toBe('src/server.ts');
    expect(published).toEqual([
      `${MAIN_REPO_ID}:${previewOf('api')}`,
      `${webId}:${previewOf('web')}`,
    ]);
    expect(result.diff.files).toEqual([]);
    const history = changes.history(id);
    expect(history.map((h) => [h.repo, h.repoPath, h.status, h.message])).toEqual(
      expect.arrayContaining([
        [MAIN_REPO_ID, 'api', 'pushed', MESSAGE],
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
    expect(after.files.map((f) => f.path)).toEqual(['api/src/server.ts']);
    expect(existsSync(join(dir, 'web', 'src', 'price.ts'))).toBe(false);
    // Discarding one repo leaves the others as they are.
    const all = await changes.discard(id, after.version);
    expect(all.files).toEqual([]);
    expect(readFileSync(join(dir, 'web', 'src', 'app.ts'), 'utf8')).toContain('web = 1');
    expect(existsSync(join(dir, WORKSPACE_RULES_FILE))).toBe(true);
  });

  it('a repo that tracks nothing of the others: one commit per repo, never in the project folder', async () => {
    const { id, dir, changes } = await setup();
    await changes.publish(id, { version: (await changes.summary(id)).version, message: MESSAGE });
    expect(existsSync(join(dir, '.git'))).toBe(false);
    expect(git(join(dir, 'web'), 'show', '--name-only', '--format=', 'HEAD')).toBe('src/price.ts');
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

describe('converting a project to repos side by side (F18)', () => {
  /** A project with one repo (the repo is the project folder). */
  async function single(workflowMode: 'chat' | 'spec' = 'chat'): Promise<string> {
    const { ready } = await projects.create({
      name: 'Tienda',
      repoUrl: 'https://github.com/acme/api',
      token: TOKEN,
      workflowMode,
    });
    return (await ready).id;
  }

  it('a project with one repo stays as it is: the repo is the project folder', async () => {
    const id = await single();
    const dir = dirOf('tienda');
    expect(projects.get(id)?.repos[0]?.path).toBe('');
    expect(existsSync(join(dir, '.git'))).toBe(true);
    expect(existsSync(join(dir, WORKSPACE_RULES_FILE))).toBe(false);
    expect(repos.workspace.layoutCandidates()).toEqual([]);
  });

  it('adding the second repo moves the first one to its folder, untouched', async () => {
    const id = await single();
    const dir = dirOf('tienda');
    // History, work not committed, an ignored file and a folder named like the new repo.
    git(dir, 'checkout', '-q', '-b', 'feature');
    writeFileSync(join(dir, 'src', 'server.ts'), 'export const api = 2;\n');
    writeFileSync(join(dir, 'notes.txt'), 'not committed\n');
    mkdirSync(join(dir, 'web'));
    writeFileSync(join(dir, 'web', 'inside.txt'), 'a folder of the repo\n');
    mkdirSync(join(dir, 'graphify-out'));
    writeFileSync(join(dir, 'graphify-out', 'graph.json'), '{}');
    const head = git(dir, 'rev-parse', 'HEAD');
    const log = git(dir, 'log', '--format=%H');

    const added = await repos.add(id, { repoUrl: 'https://github.com/acme/web', role: 'frontend' });
    expect(added.path).toBe('web');
    await settle(id);

    const api = join(dir, 'api');
    expect(projects.get(id)?.repos.map((r) => [r.path, r.status])).toEqual([
      ['api', 'ready'],
      ['web', 'ready'],
    ]);
    expect(existsSync(join(dir, '.git'))).toBe(false);
    expect(existsSync(join(dir, 'src'))).toBe(false);
    expect(git(api, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(api, 'log', '--format=%H')).toBe(log);
    expect(git(api, 'branch', '--show-current')).toBe('feature');
    expect(
      git(api, 'status', '--porcelain')
        .split('\n')
        .map((line) => line.trim())
        .sort(),
    ).toEqual(['?? notes.txt', '?? web/', 'M src/server.ts']);
    // The repo's own `web` folder moved with it; the new repo is a different folder.
    expect(readFileSync(join(api, 'web', 'inside.txt'), 'utf8')).toContain('a folder');
    expect(readFileSync(join(dir, 'web', 'src', 'app.ts'), 'utf8')).toContain('web = 1');
    expect(git(join(dir, 'web'), 'rev-parse', '--show-toplevel')).toBe(join(dir, 'web'));
    // What DevPod wrote for the old layout is gone; the graph is the project's.
    expect(existsSync(join(api, 'graphify-out'))).toBe(false);
    expect(readFileSync(join(dir, WORKSPACE_RULES_FILE), 'utf8')).toContain('| `api/` |');
    expect(graphifyCalls.filter((c) => c.startsWith('install'))).toContain(
      'install --project --platform claude @ /projects/tienda',
    );
    expect(graphifyCalls.at(-1)).toBe('update . @ /projects/tienda');
    // The diff measures the repo from its new folder, against the same base.
    const changes = createProjectChanges({
      db,
      queue,
      paths: createProjectPaths(join(base, 'projects')),
    });
    const summary = await changes.summary(id);
    expect(summary.files.map((f) => f.path).sort()).toEqual([
      'api/notes.txt',
      'api/src/server.ts',
      'api/web/inside.txt',
    ]);
    expect(readdirSync(dir).filter((n) => n.startsWith('.devpod-convert'))).toEqual([]);
  });

  it('a Spec-Driven project gets Spec Kit in the project folder, not in a repo', async () => {
    const id = await single('spec');
    const dir = dirOf('tienda');
    expect(existsSync(join(dir, '.specify'))).toBe(true);
    await repos.add(id, { repoUrl: 'https://github.com/acme/web', role: 'frontend' });
    await settle(id);
    // The install the repo carries moved with it; the project folder has its own.
    expect(existsSync(join(dir, 'api', '.specify', 'templates', 'spec-template.md'))).toBe(true);
    expect(existsSync(join(dir, '.specify', 'templates', 'spec-template.md'))).toBe(true);
    expect(specifyCalls.at(-1)).toBe('init @ /projects/tienda');
    expect(git(join(dir, 'api'), 'status', '--porcelain')).toBe('');
  });

  it('a second repo whose name is the first one takes another folder', async () => {
    const id = await single();
    await repos.add(id, { repoUrl: 'https://github.com/acme/web', role: 'frontend' });
    await settle(id);
    expect(projects.get(id)?.repos.map((r) => r.path)).toEqual(['api', 'web']);
    expect(() => pickPrincipalFolder('https://github.com/acme/api', ['api'])).not.toThrow();
    expect(pickPrincipalFolder('https://github.com/acme/api', ['api'])).toBe('api-main');
    expect(pickPrincipalFolder('https://github.com/acme/specs', [])).toBe('specs-main');
  });

  /** The layout before F18: the first repo is the project folder, the other is inside it. */
  async function legacy(): Promise<string> {
    const id = await single();
    const dir = dirOf('tienda');
    execFileSync('git', ['clone', '-q', join(base, 'web.git'), join(dir, 'web')]);
    repos.workspace.store.insert({
      id: 'legacy-web',
      projectId: id,
      slug: 'web',
      role: 'frontend',
      repoUrl: 'https://github.com/acme/web',
      previewBranch: 'preview',
      coolifyAppUuid: null,
      token: WEB_TOKEN,
    });
    repos.workspace.store.setStatus(id, 'legacy-web', 'ready', null);
    writeFileSync(join(dir, '.graphifyignore'), '# devpod:workspace (written by DevPod)\n!/web/\n');
    mkdirSync(join(dir, '.claude', 'rules'), { recursive: true });
    writeFileSync(join(dir, WORKSPACE_RULES_FILE), '<!-- devpod:workspace -->\nold map\n');
    writeFileSync(
      join(dir, '.git', 'info', 'exclude'),
      '# devpod\ngraphify-out/\n/web/\n/.claude/rules/devpod-workspace.md\n/.graphifyignore\n',
    );
    return id;
  }

  it('converts a project of the old layout at startup, leaving the nested repo where it is', async () => {
    const id = await legacy();
    const dir = dirOf('tienda');
    expect(repos.workspace.layoutCandidates()).toEqual([id]);
    writeFileSync(join(dir, 'web', 'work.txt'), 'web work\n');
    await queue.enqueue(id, () => repos.workspace.resume(id)).promise;

    const api = join(dir, 'api');
    expect(projects.get(id)?.repos.map((r) => [r.path, r.status])).toEqual([
      ['api', 'ready'],
      ['web', 'ready'],
    ]);
    expect(existsSync(join(dir, '.git'))).toBe(false);
    expect(git(api, 'rev-parse', '--show-toplevel')).toBe(api);
    expect(existsSync(join(api, '.graphifyignore'))).toBe(false);
    const exclude = readFileSync(join(api, '.git', 'info', 'exclude'), 'utf8');
    expect(exclude).not.toContain('/web/');
    expect(exclude).not.toContain('devpod-workspace.md');
    expect(exclude).toContain('graphify-out/');
    expect(existsSync(join(api, WORKSPACE_RULES_FILE))).toBe(false);
    expect(readFileSync(join(dir, 'web', 'work.txt'), 'utf8')).toContain('web work');
    expect(readFileSync(join(dir, WORKSPACE_RULES_FILE), 'utf8')).toContain('| `web/` |');
    expect(git(api, 'status', '--porcelain')).toBe('');
    // Nothing left to do: running it again changes nothing.
    expect(repos.workspace.layoutCandidates()).toEqual([id]);
    await queue.enqueue(id, () => repos.workspace.resume(id)).promise;
    expect(projects.get(id)?.repos.map((r) => r.path)).toEqual(['api', 'web']);
  });

  it('finishes a move a restart cut short', async () => {
    const id = await legacy();
    const dir = dirOf('tienda');
    // The folder is recorded and the first entries are in the staging folder.
    repos.workspace.store.setPrincipalFolder(id, 'api');
    mkdirSync(join(dir, '.devpod-convert-api'));
    renameSync(join(dir, 'src'), join(dir, '.devpod-convert-api', 'src'));
    await queue.enqueue(id, () => repos.workspace.resume(id)).promise;
    expect(existsSync(join(dir, 'api', '.git'))).toBe(true);
    expect(readFileSync(join(dir, 'api', 'src', 'server.ts'), 'utf8')).toContain('api = 1');
    expect(existsSync(join(dir, '.devpod-convert-api'))).toBe(false);
    expect(readFileSync(join(dir, 'web', 'src', 'app.ts'), 'utf8')).toContain('web = 1');
    expect(existsSync(join(dir, '.git'))).toBe(false);
  });
});

describe('deleting a project for good', () => {
  const SESSION = '0b6e5c1e-6a58-4c2c-9f0e-3d3f6d6f2a11';

  /** A project with two repos and something in every table that hangs from it. */
  async function lived(): Promise<string> {
    const id = await createApiWeb();
    db.prepare("INSERT INTO sessions (id, project_id, claude_session_id) VALUES ('s1', ?, ?)").run(
      id,
      SESSION,
    );
    db.prepare(
      "INSERT INTO messages (session_id, role, content) VALUES ('s1', 'user', 'hola')",
    ).run();
    db.prepare(
      `INSERT INTO workflow_runs (id, project_id, feature_name, branch, phase, status)
       VALUES ('w1', ?, 'Precio', '001-precio', 'plan', 'awaiting_approval')`,
    ).run(id);
    db.prepare(
      `INSERT INTO publishes (id, project_id, branch, commit_sha, message, status)
       VALUES ('pub1', ?, 'preview', 'abc', 'm', 'pushed')`,
    ).run(id);
    mkdirSync(join(base, 'projects', '.trash', 'tienda', 'old-1'), { recursive: true });
    return id;
  }

  const rowsOf = (table: string) =>
    (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

  it('asks for the name and changes nothing otherwise', async () => {
    const id = await lived();
    await expect(projects.purge(id, 'tienda')).rejects.toMatchObject({ code: 'confirm_mismatch' });
    await expect(projects.purge(id, '')).rejects.toMatchObject({ code: 'confirm_mismatch' });
    expect(existsSync(dirOf('tienda'))).toBe(true);
    expect(projects.get(id)?.status).toBe('ready');
    expect(purged).toEqual([]);
    await expect(projects.purge('nope', 'Tienda')).rejects.toMatchObject({
      code: 'project_not_found',
    });
  });

  it('is refused while Claude works, and while the project is being created', async () => {
    const id = await lived();
    let release!: () => void;
    const turn = queue.enqueue(id, () => new Promise<void>((resolve) => (release = resolve)));
    await expect(projects.purge(id, 'Tienda')).rejects.toMatchObject({ code: 'project_busy' });
    release();
    await turn.promise;
    expect(existsSync(dirOf('tienda'))).toBe(true);

    db.prepare("UPDATE projects SET status = 'creating' WHERE id = ?").run(id);
    await expect(projects.purge(id, 'Tienda')).rejects.toMatchObject({ code: 'project_creating' });
  });

  it('removes the folders, the trash and every row, tokens included', async () => {
    const id = await lived();
    const dir = dirOf('tienda');
    expect(rowsOf('credentials')).toBe(1);
    await projects.purge(id, '  Tienda ');
    expect(existsSync(dir)).toBe(false);
    expect(existsSync(join(base, 'projects', '.trash', 'tienda'))).toBe(false);
    for (const table of [
      'projects',
      'project_repos',
      'credentials',
      'sessions',
      'messages',
      'workflow_runs',
      'publishes',
    ]) {
      expect(rowsOf(table), table).toBe(0);
    }
    expect(projects.list()).toEqual([]);
    // What lives outside is handed over: every repo, and the Claude sessions.
    expect(purged).toHaveLength(1);
    expect(purged[0]).toMatchObject({ projectId: id, slug: 'tienda', claudeSessionIds: [SESSION] });
    expect(purged[0]?.repoIds).toHaveLength(2);
    // Other projects are not touched, and the name is free again.
    const again = await projects.create({
      name: 'Tienda',
      repoUrl: 'https://github.com/acme/api',
      token: TOKEN,
    });
    expect((await again.ready).status).toBe('ready');
  });

  it('deletes a failed project too, and one whose cleanup hook fails', async () => {
    const id = await lived();
    db.prepare("UPDATE projects SET status = 'error' WHERE id = ?").run(id);
    const broken = createProjectService({
      db,
      vault,
      paths: createProjectPaths(join(base, 'projects')),
      github: { verifyPushAccess: async () => ({ defaultBranch: 'main', private: true }) },
      author,
      queue,
      onPurge: () => Promise.reject(new Error('cannot clean')),
      onCleanupError: (projectId) => purged.push({ projectId } as PurgeInfo),
      bootstrap: () => Promise.reject(new Error('unused')),
    });
    await broken.purge(id, 'Tienda');
    expect(rowsOf('projects')).toBe(0);
    expect(purged).toEqual([{ projectId: id }]);
  });

  it('answers 204, and 400 when the name is not the project name', async () => {
    const id = await lived();
    const app = buildApp({ auth: openAccess, projects, repos });
    const wrong = await app.inject({
      method: 'POST',
      url: `/api/projects/${id}/purge`,
      payload: { confirm: 'otro' },
    });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json()).toMatchObject({ error: 'confirm_mismatch', field: 'confirm' });
    expect(
      (await app.inject({ method: 'POST', url: `/api/projects/${id}/purge`, payload: {} }))
        .statusCode,
    ).toBe(400);
    const ok = await app.inject({
      method: 'POST',
      url: `/api/projects/${id}/purge`,
      payload: { confirm: 'Tienda' },
    });
    expect(ok.statusCode).toBe(204);
    expect(existsSync(dirOf('tienda'))).toBe(false);
    await app.close();
  });

  it('removes what Claude keeps of the conversations, and only that', async () => {
    const home = join(base, 'home');
    const claude = join(home, '.claude');
    const projectDir = join(base, 'projects', 'tienda');
    const encode = (path: string) => path.replace(/[^a-zA-Z0-9]/g, '-');
    const mine = join(claude, 'projects', encode(projectDir));
    const other = join(claude, 'projects', encode(`${projectDir}-2`));
    for (const dir of [
      mine,
      other,
      join(claude, 'session-env', SESSION),
      join(claude, 'file-history', SESSION),
      join(claude, 'session-env', 'keep-me'),
    ]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'x.jsonl'), '{}\n');
    }
    await removeClaudeHistory({ home, projectDir, sessionIds: [SESSION, '../../etc', ''] });
    expect(existsSync(mine)).toBe(false);
    expect(existsSync(join(claude, 'session-env', SESSION))).toBe(false);
    expect(existsSync(join(claude, 'file-history', SESSION))).toBe(false);
    expect(existsSync(other)).toBe(true);
    expect(existsSync(join(claude, 'session-env', 'keep-me'))).toBe(true);
    // Nothing there: not an error.
    await removeClaudeHistory({ home: join(base, 'empty'), projectDir, sessionIds: [SESSION] });
  });
});

describe('creating the repo when it does not exist (F21)', () => {
  const create = {
    name: 'Nueva',
    repoUrl: 'https://github.com/acme/nueva',
    token: TOKEN,
  };

  it('a link to a missing repo is an error, and nothing is created', async () => {
    missingRepos.add('nueva');
    await expect(projects.create(create)).rejects.toMatchObject({ code: 'repo_not_found' });
    expect(createdRepos).toEqual([]);
    expect(projects.list()).toEqual([]);
    expect(existsSync(dirOf('nueva'))).toBe(false);
  });

  it("with the person's yes it creates the repo (private) and the project clones it", async () => {
    missingRepos.add('nueva');
    const { project, ready } = await projects.create({
      ...create,
      createIfMissing: { description: 'Mi tienda' },
    });
    expect(project.status).toBe('creating');
    const done = await ready;
    expect(done.status).toBe('ready');
    expect(createdRepos).toEqual([
      { org: null, name: 'nueva', private: true, description: 'Mi tienda' },
    ]);
    // An empty repo gets its README and first commit like any other.
    expect(git(dirOf('nueva'), 'log', '--format=%s')).toContain('chore: initial commit');
  });

  it('creates it in the organization the link names, and public if asked', async () => {
    missingRepos.add('nueva');
    const { ready } = await projects.create({
      ...create,
      repoUrl: 'https://github.com/otra-org/nueva',
      createIfMissing: { private: false },
    });
    expect((await ready).status).toBe('ready');
    expect(createdRepos).toMatchObject([{ org: 'otra-org', private: false }]);
  });

  it('does not touch a repo that exists, even with the flag', async () => {
    const { ready } = await projects.create({
      name: 'Existente',
      repoUrl: 'https://github.com/acme/api',
      token: TOKEN,
      createIfMissing: {},
    });
    expect((await ready).status).toBe('ready');
    expect(createdRepos).toEqual([]);
  });

  it('shows what GitHub refuses next to the repo field of an extra repo, and creates nothing in the project', async () => {
    missingRepos.add('nueva');
    const refuse = (error: GitHubError) => {
      const original = createdRepos.push.bind(createdRepos);
      createdRepos.push = (...items: NewRepo[]) => {
        original(...items);
        throw error;
      };
    };
    refuse(new GitHubError('repo_name_rejected', 'exists'));
    await expect(
      projects.create({
        name: 'Con extra',
        repoUrl: 'https://github.com/acme/api',
        token: TOKEN,
        repos: [{ repoUrl: 'https://github.com/acme/nueva', createIfMissing: {} }],
      }),
    ).rejects.toMatchObject({ field: 'repos.0.repoUrl', inner: { code: 'repo_name_rejected' } });
    expect(projects.list()).toEqual([]);
  });

  it('an extra repo that does not exist is created with the project', async () => {
    missingRepos.add('web2');
    const { ready } = await projects.create({
      name: 'Dos repos',
      repoUrl: 'https://github.com/acme/api',
      token: TOKEN,
      repos: [{ repoUrl: 'https://github.com/acme/web2', createIfMissing: { private: true } }],
    });
    const done = await ready;
    expect(done.status).toBe('ready');
    expect(createdRepos).toMatchObject([{ name: 'web2', private: true }]);
    expect(done.repos.map((r) => [r.path, r.status])).toEqual([
      ['api', 'ready'],
      ['web2', 'ready'],
    ]);
  });

  it('can be added to an existing project the same way', async () => {
    const id = await createApiWeb();
    missingRepos.add('nuevo-repo');
    await expect(
      repos.add(id, { repoUrl: 'https://github.com/acme/nuevo-repo', role: 'other' }),
    ).rejects.toMatchObject({ code: 'repo_not_found' });
    expect(createdRepos).toEqual([]);
    const added = await repos.add(id, {
      repoUrl: 'https://github.com/acme/nuevo-repo',
      createIfMissing: { description: 'Docs' },
    });
    expect(added.path).toBe('nuevo-repo');
    await settle(id);
    expect(createdRepos).toMatchObject([
      { name: 'nuevo-repo', private: true, description: 'Docs' },
    ]);
    expect(projects.get(id)?.repos.at(-1)).toMatchObject({ path: 'nuevo-repo', status: 'ready' });
  });

  it('the API refuses a flag that is not what it should be, and answers with the field', async () => {
    const app = buildApp({ auth: openAccess, projects, repos });
    const post = (body: object) =>
      app.inject({ method: 'POST', url: '/api/projects', payload: { ...create, ...body } });
    missingRepos.add('nueva');
    const missing = await post({});
    expect(missing.statusCode).toBe(422);
    expect(missing.json()).toMatchObject({ error: 'repo_not_found', field: 'repoUrl' });
    expect((await post({ createIfMissing: { private: 'yes' } })).statusCode).toBe(400);
    const ok = await post({ createIfMissing: { private: true } });
    expect(ok.statusCode).toBe(202);
    const { id } = ok.json() as { id: string };
    await app.close();
    // The clone runs in the background: it must end before the folder and the database go
    // (a queue other than the project's says nothing about it).
    await vi.waitFor(() => expect(projects.get(id)?.status).not.toBe('creating'), {
      timeout: 15_000,
    });
  });
});
