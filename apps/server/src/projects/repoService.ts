import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Database } from 'better-sqlite3';
import {
  addRepoInputSchema,
  MAIN_REPO_ID,
  updateRepoInputSchema,
  type AddRepoInput,
  type ProjectDto,
  type UpdateRepoInput,
} from '@devpod/shared';
import type { TurnQueue } from '../agent/queue.js';
import { parseGitHubRepoUrl, type GitHubClient } from '../credentials/github.js';
import {
  verifyOrCreateRepo,
  type EnsureRepoOptions,
  type RepoCreator,
} from '../credentials/ensureRepo.js';
import { resolveToken, type GithubTokens } from '../credentials/tokens.js';
import type { Vault } from '../credentials/vault.js';
import { redact } from '../git/exec.js';
import {
  cloneRepo,
  runGraphify,
  type CloneInput,
  type GitAuthor,
  type GraphifyRunner,
} from './bootstrap.js';
import type { ProjectPaths } from './paths.js';
import { createRepoStore, type RepoStore, type WorkspaceRepo } from './repos.js';
import { interruptedMove, moveIntoFolder } from './layout.js';
import {
  folderFromRepoUrl,
  isReservedFolder,
  pickPrincipalFolder,
  removeLegacyWorkspaceFiles,
  writeWorkspaceFiles,
} from './workspace.js';
import {
  hasSpecKit,
  installSpecKit,
  runSpecKit,
  type SpecKitRunner,
} from '../workflows/speckit.js';

export type RepoErrorCode =
  | 'project_not_found'
  | 'project_not_ready'
  | 'project_busy'
  | 'repo_missing'
  | 'repo_creating'
  | 'repo_duplicate'
  | 'folder_invalid'
  | 'folder_taken'
  | 'too_many_repos';

export class RepoError extends Error {
  override name = 'RepoError';
  constructor(
    readonly code: RepoErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** Most extra repos a project can have. */
export const MAX_EXTRA_REPOS = 5;

export type CloneRunner = (input: CloneInput) => Promise<{ headCommit: string }>;

interface ProjectRow {
  id: string;
  slug: string;
  name: string;
  workflow_mode: ProjectDto['workflowMode'];
  status: ProjectDto['status'];
}

export interface WorkspaceDeps {
  db: Database;
  vault: Vault;
  paths: ProjectPaths;
  author: GitAuthor;
  /** Clones an extra repo into its folder. Tests map the GitHub URL to a local remote. */
  clone?: CloneRunner;
  graphify?: GraphifyRunner;
  specify?: SpecKitRunner;
  onError?: (error: unknown, context: string) => void;
}

/**
 * The work shared by project creation and the repo routes: clone an extra repo into its
 * folder, and keep the workspace files and the single graph in step with the repos.
 */
export function createWorkspace(deps: WorkspaceDeps) {
  const { db, vault, paths, author } = deps;
  const clone = deps.clone ?? cloneRepo;
  const graphify = deps.graphify ?? runGraphify;
  const specify = deps.specify ?? runSpecKit;
  const store = createRepoStore(db, vault);
  const projectOf = db.prepare<[string], ProjectRow>(
    'SELECT id, slug, name, workflow_mode, status FROM projects WHERE id = ?',
  );

  /** Clones one extra repo (status creating) and leaves it ready or in error. */
  async function cloneExtra(projectId: string, repoId: string): Promise<void> {
    const project = projectOf.get(projectId);
    const repo = store.get(projectId, repoId);
    if (!project || !repo || repo.principal) return;
    let token: string | undefined;
    try {
      token = store.token(projectId, repoId);
      const resolve = (relative: string) => paths.resolveInProject(project.slug, relative);
      const dir = await resolve(repo.path);
      const { headCommit } = await clone({
        dir,
        resolve: (relative) => resolve(join(repo.path, relative)),
        cloneUrl: parseGitHubRepoUrl(repo.repoUrl).cloneUrl,
        token,
        projectName: project.name,
        author,
      });
      store.setBase(projectId, repoId, headCommit);
      store.setStatus(projectId, repoId, 'ready', null);
    } catch (error) {
      deps.onError?.(error, 'clone extra repo');
      const message = error instanceof Error ? error.message : String(error);
      store.setStatus(
        projectId,
        repoId,
        'error',
        redact(message, token ? [token] : []).slice(0, 2000),
      );
    }
  }

  /**
   * Rewrites the files Claude reads about the repos and, unless only settings changed,
   * rebuilds the single graph.
   */
  async function refresh(projectId: string, options: { graph?: boolean } = {}): Promise<void> {
    const project = projectOf.get(projectId);
    if (!project) return;
    const resolve = (relative: string) => paths.resolveInProject(project.slug, relative);
    await writeWorkspaceFiles(resolve, project.name, store.list(projectId));
    if (options.graph !== false) await graphify(['update', '.'], paths.projectDir(project.slug));
  }

  /**
   * A project with one repo at its folder becomes a folder of repos side by side (F18): the
   * repo moves to its own folder, what DevPod wrote in it for the old layout goes, and
   * Graphify and Spec Kit are installed in the project folder. Idempotent. Runs in the
   * project's queue slot: no turn or git job may touch the folder meanwhile.
   */
  async function convert(projectId: string): Promise<void> {
    const project = projectOf.get(projectId);
    if (!project || project.status !== 'ready') return;
    const [first, ...others] = store.list(projectId);
    if (!first || first.path !== '') return;
    const folder = pickPrincipalFolder(
      first.repoUrl,
      others.map((repo) => repo.path),
    );
    // Only the repos already cloned inside the folder stay where they are. A repo that is
    // still to be cloned has no folder yet, and an entry with its name belongs to the first repo.
    const cloned = others.filter((repo) => repo.status === 'ready').map((repo) => repo.path);
    const dir = paths.projectDir(project.slug);
    // The folder is recorded first: a restart finishes the move instead of losing track.
    store.setPrincipalFolder(projectId, folder);
    await moveIntoFolder(dir, folder, cloned);
    await finishConversion(project, folder, cloned);
  }

  /** What follows the move; also run for a move a restart interrupted. */
  async function finishConversion(
    project: ProjectRow,
    folder: string,
    extraFolders: readonly string[],
  ): Promise<void> {
    const inRepo = (relative: string) =>
      paths.resolveInProject(project.slug, join(folder, relative));
    await removeLegacyWorkspaceFiles(inRepo, extraFolders);
    // The graph of the old layout lived in the repo's folder: it is rebuilt in the project's.
    await rm(await inRepo('graphify-out'), { recursive: true, force: true });
    await prepareFolder(project);
    await refresh(project.id);
  }

  /** The Graphify skill, and Spec Kit in Spec-Driven projects, in the project folder. */
  async function prepareFolder(project: ProjectRow): Promise<void> {
    const dir = paths.projectDir(project.slug);
    const resolve = (relative: string) => paths.resolveInProject(project.slug, relative);
    await graphify(['install', '--project', '--platform', 'claude'], dir);
    if (project.workflow_mode === 'spec' && !(await hasSpecKit(resolve))) {
      await installSpecKit(dir, resolve, specify);
    }
  }

  const needsLayoutCheck = db.prepare<[], { id: string }>(
    `SELECT id FROM projects WHERE status = 'ready' AND (principal_folder IS NOT NULL OR id IN
       (SELECT project_id FROM project_repos WHERE status != 'removed'))`,
  );

  /** Projects that may have layout work left: a move to finish or repos still nested. */
  const layoutCandidates = (): string[] => needsLayoutCheck.all().map((row) => row.id);

  /**
   * At startup, in the project's queue slot: converts a project that still has the layout of
   * before F18 (extra repos inside the first one) and finishes a move a restart interrupted.
   */
  async function resume(projectId: string): Promise<void> {
    const project = projectOf.get(projectId);
    if (!project || project.status !== 'ready') return;
    const [first, ...others] = store.list(projectId);
    if (!first) return;
    if (first.path === '') {
      if (others.length > 0) await convert(projectId);
      return;
    }
    const dir = paths.projectDir(project.slug);
    if ((await interruptedMove(dir)) !== first.path) return;
    const cloned = others.filter((repo) => repo.status === 'ready').map((repo) => repo.path);
    await moveIntoFolder(dir, first.path, cloned);
    await finishConversion(project, first.path, cloned);
  }

  return { store, cloneExtra, refresh, convert, resume, layoutCandidates };
}

export type Workspace = ReturnType<typeof createWorkspace>;

/** Checks a folder for a new extra repo; `taken` are the folders other repos use. */
export function checkFolder(
  folder: string,
  projectDir: string | null,
  taken: readonly string[],
): void {
  if (folder === '' || isReservedFolder(folder)) {
    throw new RepoError('folder_invalid', 'reserved or empty folder name');
  }
  // projectDir null: the project folder is still a repo, whose content moves into its own
  // folder before the new repo is cloned, so nothing in it can be in the way.
  if (taken.includes(folder) || (projectDir !== null && existsSync(join(projectDir, folder)))) {
    throw new RepoError('folder_taken', 'the folder already exists in the project');
  }
}

export interface RepoServiceDeps extends WorkspaceDeps {
  /** Without the creator half, a link to a missing repo can only fail (F21). */
  github: GitHubClient & Partial<RepoCreator>;
  /** Pauses between the checks after a repo is created; tests pass a no-op. */
  ensureRepo?: EnsureRepoOptions;
  /** Saved tokens (F16): a repo can name one instead of bringing its own. */
  tokens?: Pick<GithubTokens, 'secret'>;
  queue?: Pick<TurnQueue, 'isBusy' | 'waiting' | 'enqueue'>;
  /** After a change of the repos (the server refreshes the project list and deploys). */
  onChanged?: (projectId: string) => void;
  /** A repo's Coolify app changed or the repo left the project: drop its deploy status. */
  onAppChanged?: (projectId: string, repoId: string) => void;
}

/** POST/PATCH/DELETE /api/projects/:id/repos: the extra repos of a ready project. */
export function createRepoService(deps: RepoServiceDeps) {
  const { db, paths, github } = deps;
  const workspace = createWorkspace(deps);
  const { store } = workspace;
  const projectOf = db.prepare<[string], ProjectRow>(
    'SELECT id, slug, name, workflow_mode, status FROM projects WHERE id = ?',
  );

  function readyProject(projectId: string): ProjectRow {
    const project = projectOf.get(projectId);
    if (!project || project.status === 'archived') {
      throw new RepoError('project_not_found', 'project not found');
    }
    if (project.status !== 'ready') throw new RepoError('project_not_ready', 'project not ready');
    return project;
  }

  function assertIdle(projectId: string): void {
    const queue = deps.queue;
    if (queue && (queue.isBusy(projectId) || queue.waiting(projectId).length > 0)) {
      throw new RepoError('project_busy', 'a turn or a git job is running');
    }
  }

  /** In the project's queue slot, so no turn sees a half-cloned repo or graph. */
  function inSlot(projectId: string, job: () => Promise<void>): void {
    const run = async () => {
      try {
        await job();
      } catch (error) {
        deps.onError?.(error, 'workspace job');
      } finally {
        deps.onChanged?.(projectId);
      }
    };
    if (deps.queue) void deps.queue.enqueue(projectId, run).promise.catch(() => undefined);
    else void run();
  }

  function extraOf(projectId: string, repoId: string): WorkspaceRepo {
    const repo = repoId === MAIN_REPO_ID ? undefined : store.get(projectId, repoId);
    if (!repo) throw new RepoError('repo_missing', 'repo not found');
    return repo;
  }

  return {
    /**
     * Adds an extra repo: checked now, cloned in the project's slot (status creating).
     * `userId`: who adds it, to use one of their saved tokens.
     */
    async add(projectId: string, rawInput: AddRepoInput, userId?: string): Promise<WorkspaceRepo> {
      const input = addRepoInputSchema.parse(rawInput);
      readyProject(projectId);
      assertIdle(projectId);
      const current = store.list(projectId);
      if (current.length - 1 >= MAX_EXTRA_REPOS) {
        throw new RepoError('too_many_repos', 'too many repos');
      }
      const repo = parseGitHubRepoUrl(input.repoUrl);
      if (current.some((r) => parseGitHubRepoUrl(r.repoUrl).cloneUrl === repo.cloneUrl)) {
        throw new RepoError('repo_duplicate', 'the repo is already in the project');
      }
      const folder = input.folder ?? folderFromRepoUrl(repo.cloneUrl);
      const project = readyProject(projectId);
      checkFolder(
        folder,
        current[0]?.path === '' ? null : paths.projectDir(project.slug),
        current.map((r) => r.path),
      );
      const { token, tokenId } = resolveToken(deps.tokens, userId, input) ?? {
        token: store.token(projectId, MAIN_REPO_ID),
        tokenId: store.principalTokenId(projectId),
      };
      await verifyOrCreateRepo(github, repo, token, input.createIfMissing, deps.ensureRepo);

      // Synchronous from here: checked again after GitHub, then written.
      readyProject(projectId);
      assertIdle(projectId);
      const id = randomUUID();
      try {
        store.insert({
          id,
          projectId,
          slug: folder,
          role: input.role,
          repoUrl: repo.cloneUrl,
          previewBranch: input.previewBranch,
          coolifyAppUuid: input.coolifyAppUuid ?? null,
          token,
          githubTokenId: tokenId,
        });
      } catch (error) {
        if (error instanceof Error && /UNIQUE constraint failed/.test(error.message)) {
          throw new RepoError('folder_taken', 'the folder already exists in the project');
        }
        throw error;
      }
      inSlot(projectId, async () => {
        await workspace.convert(projectId);
        await workspace.cloneExtra(projectId, id);
        await workspace.refresh(projectId);
      });
      const added = store.get(projectId, id);
      if (!added) throw new Error('repo disappeared');
      return added;
    },

    update(projectId: string, repoId: string, rawInput: UpdateRepoInput): WorkspaceRepo {
      const input = updateRepoInputSchema.parse(rawInput);
      readyProject(projectId);
      assertIdle(projectId);
      const repo = extraOf(projectId, repoId);
      store.updateSettings(projectId, repoId, {
        role: input.role ?? repo.role,
        previewBranch: input.previewBranch ?? repo.previewBranch,
        coolifyAppUuid:
          input.coolifyAppUuid === undefined ? repo.coolifyAppUuid : input.coolifyAppUuid,
      });
      inSlot(projectId, () => workspace.refresh(projectId, { graph: false }));
      if (input.coolifyAppUuid !== undefined && input.coolifyAppUuid !== repo.coolifyAppUuid) {
        deps.onAppChanged?.(projectId, repoId);
      }
      const updated = store.get(projectId, repoId);
      if (!updated) throw new Error('repo disappeared');
      return updated;
    },

    /**
     * Takes a repo out of the project. A failed clone is deleted; a ready repo's folder goes
     * to the trash (outside the project folder) and its token is erased.
     */
    async remove(projectId: string, repoId: string): Promise<void> {
      const project = readyProject(projectId);
      assertIdle(projectId);
      const repo = extraOf(projectId, repoId);
      if (repo.status === 'creating') throw new RepoError('repo_creating', 'still cloning');
      deps.onAppChanged?.(projectId, repoId);
      const dir = join(paths.projectDir(project.slug), repo.path);
      if (repo.status === 'error') {
        store.deleteFailed(projectId, repoId);
        await rm(await paths.resolveInProject(project.slug, repo.path), {
          recursive: true,
          force: true,
        });
      } else {
        // Synchronous: no turn can start between the check and the move.
        if (existsSync(dir)) {
          const trash = paths.trashDir(project.slug);
          mkdirSync(trash, { recursive: true });
          renameSync(dir, join(trash, `${repo.path}-${Date.now()}`));
        }
        store.markRemoved(projectId, repoId);
      }
      inSlot(projectId, () => workspace.refresh(projectId));
    },

    workspace,
  };
}

export type RepoService = ReturnType<typeof createRepoService>;

export { type RepoStore };
