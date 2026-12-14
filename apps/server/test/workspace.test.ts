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
import { MAIN_REPO_ID, projectDtoSchema } from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TurnQueue } from '../src/agent/queue.js';
import { buildApp } from '../src/app.js';
import { GitHubError, type GitHubClient } from '../src/credentials/github.js';
import { Vault } from '../src/credentials/vault.js';
import { migrate } from '../src/db/migrate.js';
import { bootstrapProject, cloneRepo, type GraphifyRunner } from '../src/projects/bootstrap.js';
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
