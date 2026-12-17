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
import {
  ensureExcluded,
  folderFromRepoUrl,
  isReservedFolder,
  writeWorkspaceFiles,
} from './workspace.js';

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
  const store = createRepoStore(db, vault);
  const projectOf = db.prepare<[string], ProjectRow>(
    'SELECT id, slug, name, status FROM projects WHERE id = ?',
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
      // Excluded before the clone, so the principal's git never sees the folder.
      await ensureExcluded(resolve, [`/${repo.path}/`]);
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

  return { store, cloneExtra, refresh };
}

export type Workspace = ReturnType<typeof createWorkspace>;

/** Checks a folder for a new extra repo; `taken` are the folders other repos use. */
export function checkFolder(folder: string, projectDir: string, taken: readonly string[]): void {
  if (folder === '' || isReservedFolder(folder)) {
    throw new RepoError('folder_invalid', 'reserved or empty folder name');
  }
  if (taken.includes(folder) || existsSync(join(projectDir, folder))) {
    throw new RepoError('folder_taken', 'the folder already exists in the project');
  }
}

export interface RepoServiceDeps extends WorkspaceDeps {
  github: GitHubClient;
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
    'SELECT id, slug, name, status FROM projects WHERE id = ?',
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
        paths.projectDir(project.slug),
        current.map((r) => r.path),
      );
      const { token, tokenId } = resolveToken(deps.tokens, userId, input) ?? {
        token: store.token(projectId, MAIN_REPO_ID),
        tokenId: store.principalTokenId(projectId),
      };
      await github.verifyPushAccess(repo, token);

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
