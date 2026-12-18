import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import type { Database } from 'better-sqlite3';
import type { CreateProjectInput, ProjectDto, UpdateProjectInput } from '@devpod/shared';
import { createProjectInputSchema, updateProjectInputSchema } from '@devpod/shared';
import { GitHubError, parseGitHubRepoUrl, type GitHubClient } from '../credentials/github.js';
import {
  verifyOrCreateRepo,
  type EnsureRepoOptions,
  type RepoCreator,
} from '../credentials/ensureRepo.js';
import { resolveToken, type GithubTokens } from '../credentials/tokens.js';
import type { Vault } from '../credentials/vault.js';
import { redact } from '../git/exec.js';
import type { TurnQueue } from '../agent/queue.js';
import type { BootstrapInput, BootstrapResult, GitAuthor } from './bootstrap.js';
import { PathError, slugify, type ProjectPaths } from './paths.js';
import { createRepoStore, repoDto, type WorkspaceRepo } from './repos.js';
import { checkFolder, createWorkspace, RepoError, type Workspace } from './repoService.js';
import { folderFromRepoUrl, pickPrincipalFolder } from './workspace.js';

export type ProjectErrorCode =
  | 'invalid_name'
  | 'slug_taken'
  | 'slug_archived'
  | 'folder_exists'
  | 'project_not_found'
  | 'project_not_failed'
  | 'project_creating'
  | 'project_busy'
  | 'name_taken'
  | 'confirm_mismatch';

/**
 * An error about one field of a form, possibly nested (repos.1.token): the route answers
 * with the inner error's code and message and this field.
 */
export class FieldError extends Error {
  override name = 'FieldError';
  constructor(
    readonly inner: ProjectError | GitHubError | RepoError,
    readonly field: string,
  ) {
    super(inner.message);
  }
}

export class ProjectError extends Error {
  override name = 'ProjectError';
  constructor(
    readonly code: ProjectErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface ProjectServiceDeps {
  db: Database;
  vault: Vault;
  paths: ProjectPaths;
  /** Without the creator half, a link to a missing repo can only fail (F21). */
  github: GitHubClient & Partial<RepoCreator>;
  /** Pauses between the checks after a repo is created; tests pass a no-op. */
  ensureRepo?: EnsureRepoOptions;
  /** Saved tokens (F16): a form can name one instead of bringing its own. */
  tokens?: Pick<GithubTokens, 'secret'>;
  bootstrap: (input: BootstrapInput) => Promise<BootstrapResult>;
  author: GitAuthor;
  onBootstrapError?: (projectId: string, error: unknown) => void;
  /** Turns and git jobs of each project: a busy project is not archived. */
  queue?: Pick<TurnQueue, 'isBusy' | 'waiting'> & Partial<Pick<TurnQueue, 'enqueue'>>;
  /** After archiving: close the project's chats. */
  onArchived?: (projectId: string) => void;
  /**
   * Deleting a project (purge): what lives outside the database and the project folder (the
   * history Claude keeps, the deploy status). Runs after the folders are gone; a failure here
   * is reported with `onCleanupError` and does not stop the delete.
   */
  onPurge?: (info: PurgeInfo) => Promise<void>;
  onCleanupError?: (projectId: string, error: unknown) => void;
  /** After an edit (the server restarts the deploy status if the Coolify app changed). */
  onUpdated?: (before: ProjectDto, after: ProjectDto) => void;
  /** Clones the extra repos of a new project and keeps the workspace files (F5). */
  workspace?: Workspace;
}

export interface PurgeInfo {
  projectId: string;
  slug: string;
  /** Every repo of the project, the first one included. */
  repoIds: string[];
  /** `claude_session_id` of the project's chats. */
  claudeSessionIds: string[];
}

export interface CreatedProject {
  project: ProjectDto;
  /** Settles when the folder is ready or failed; never rejects. */
  ready: Promise<ProjectDto>;
}

export interface ProjectService {
  list(): ProjectDto[];
  get(id: string): ProjectDto | undefined;
  /** `userId`: who creates it, to use one of their saved tokens. */
  create(input: CreateProjectInput, userId?: string): Promise<CreatedProject>;
  /**
   * Deletes a project whose creation failed: its row, token, sessions and the partial clone.
   * Frees its name for a new try. Other states are refused (archiving is not built yet).
   */
  removeFailed(id: string): Promise<void>;
  /**
   * Archives a ready project: it leaves the list, its sessions stop taking messages and its
   * GitHub token is deleted. The folder and the history stay on the server, and the name stays
   * taken (there is no restore yet). Refused while a turn or a git job runs or waits.
   */
  archive(id: string): void;
  /**
   * Deletes a project for good, with everything that belongs to it: its folder and the repos
   * in it, the trash, chats, history, runs, tokens and shares, and what Claude keeps of its
   * conversations. The name is free afterwards. GitHub and Coolify are not touched. `confirm`
   * must be the project's name. Refused while it is being created or while a turn or a git job
   * runs; it waits its turn in the project's queue, so none starts meanwhile.
   */
  purge(id: string, confirm: string): Promise<void>;
  /** DELETE /api/projects/:id: removeFailed for a failed project, archive for a ready one. */
  remove(id: string): Promise<void>;
  /**
   * PATCH /api/projects/:id on a ready project. A new token is checked against GitHub
   * (push permission on the same repo) before it replaces the stored one.
   */
  update(id: string, input: UpdateProjectInput, userId?: string): Promise<ProjectDto>;
}

interface ProjectRow {
  id: string;
  slug: string;
  name: string;
  repo_url: string;
  preview_branch: string;
  coolify_app_uuid: string | null;
  workflow_mode: ProjectDto['workflowMode'];
  repo_role: WorkspaceRepo['role'];
  status: ProjectDto['status'];
  status_detail: string | null;
  created_at: string;
}

const COLUMNS = `id, slug, name, repo_url, preview_branch, coolify_app_uuid, workflow_mode, repo_role,
                 status, status_detail, created_at`;

function toDto(row: ProjectRow, repos: WorkspaceRepo[]): ProjectDto {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    repoUrl: row.repo_url,
    previewBranch: row.preview_branch,
    coolifyAppUuid: row.coolify_app_uuid,
    workflowMode: row.workflow_mode,
    status: row.status,
    statusDetail: row.status_detail,
    createdAt: row.created_at,
    repos: repos.map(repoDto),
  };
}

export function createProjectService(deps: ProjectServiceDeps): ProjectService {
  const { db, vault, paths, github, bootstrap, author } = deps;
  const repoStore = createRepoStore(db, vault);
  const workspace = deps.workspace ?? createWorkspace({ db, vault, paths, author });
  const dtoOf = (row: ProjectRow): ProjectDto => toDto(row, repoStore.list(row.id));

  const selectAll = db.prepare<[], ProjectRow>(
    `SELECT ${COLUMNS} FROM projects WHERE status != 'archived' ORDER BY created_at, rowid`,
  );
  const selectOne = db.prepare<[string], ProjectRow>(
    `SELECT ${COLUMNS} FROM projects WHERE id = ?`,
  );
  const slugOwner = db.prepare<[string], { status: ProjectDto['status'] }>(
    'SELECT status FROM projects WHERE slug = ?',
  );
  const archiveProject = db.prepare<[string]>(
    `UPDATE projects SET status = 'archived', status_detail = NULL,
       archived_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE id = ? AND status = 'ready'`,
  );
  const deleteCredentials = db.prepare<[string]>('DELETE FROM credentials WHERE project_id = ?');
  const updateCredential = db.prepare(
    `UPDATE credentials SET ciphertext = ?, iv = ?, auth_tag = ?, key_version = ?,
       github_token_id = (SELECT id FROM github_tokens WHERE id = ?),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE project_id = ?`,
  );
  const updateSettings = db.prepare(
    `UPDATE projects SET name = @name, repo_role = @repoRole, coolify_app_uuid = @coolifyAppUuid,
       preview_branch = @previewBranch, workflow_mode = @workflowMode, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE id = @id AND status = 'ready'`,
  );
  const nameOwner = db.prepare<[string, string], { id: string }>(
    `SELECT id FROM projects
     WHERE status != 'archived' AND id != ? AND lower(trim(name)) = lower(?) LIMIT 1`,
  );
  const insertProject = db.prepare(
    `INSERT INTO projects (id, slug, name, repo_url, preview_branch, coolify_app_uuid, workflow_mode,
       repo_role, principal_folder)
     VALUES (@id, @slug, @name, @repoUrl, @previewBranch, @coolifyAppUuid, @workflowMode,
       @repoRole, @principalFolder)`,
  );
  const insertCredential = db.prepare(
    `INSERT INTO credentials (id, project_id, ciphertext, iv, auth_tag, key_version,
       github_token_id)
     VALUES (?, ?, ?, ?, ?, ?, (SELECT id FROM github_tokens WHERE id = ?))`,
  );
  const deleteAnyProject = db.prepare<[string]>('DELETE FROM projects WHERE id = ?');
  const claudeSessionsOf = db.prepare<[string], { claude_session_id: string }>(
    'SELECT claude_session_id FROM sessions WHERE project_id = ? AND claude_session_id IS NOT NULL',
  );
  const deleteProject = db.prepare<[string]>(
    "DELETE FROM projects WHERE id = ? AND status = 'error'",
  );
  const setBase = db.prepare<[string, string]>('UPDATE projects SET base_commit = ? WHERE id = ?');
  const setStatus = db.prepare(
    `UPDATE projects SET status = ?, status_detail = ?,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`,
  );

  function get(id: string): ProjectDto | undefined {
    const row = selectOne.get(id);
    return row ? dtoOf(row) : undefined;
  }

  function mustGet(id: string): ProjectDto {
    const project = get(id);
    if (!project) throw new Error(`project ${id} disappeared`);
    return project;
  }

  /** A turn or a git job (publish, diff, discard) of the project is running or queued. */
  function assertIdle(id: string): void {
    const queue = deps.queue;
    if (queue && (queue.isBusy(id) || queue.waiting(id).length > 0)) {
      throw new ProjectError('project_busy', 'a turn or a git job is running');
    }
  }

  /** The project must be ready to be edited; returns its row. */
  function editable(id: string): ProjectRow {
    const project = selectOne.get(id);
    if (!project || project.status === 'archived') {
      throw new ProjectError('project_not_found', 'project not found');
    }
    if (project.status === 'creating') {
      throw new ProjectError('project_creating', 'the project is still being created');
    }
    if (project.status !== 'ready') {
      throw new ProjectError('project_not_found', 'only ready projects are edited');
    }
    return project;
  }

  function archive(id: string): void {
    const project = selectOne.get(id);
    if (!project || project.status === 'archived') {
      throw new ProjectError('project_not_found', 'project not found');
    }
    if (project.status === 'creating') {
      throw new ProjectError('project_creating', 'the project is still being created');
    }
    if (project.status !== 'ready') {
      throw new ProjectError('project_not_found', 'only ready projects are archived');
    }
    // All synchronous from here: no turn can be enqueued between the check and the update
    // (sessions.send checks the status and enqueues in one go too).
    assertIdle(id);
    db.transaction(() => {
      deleteCredentials.run(id);
      repoStore.forgetTokens(id);
      archiveProject.run(id);
    })();
    deps.onArchived?.(id);
  }

  return {
    list: () => selectAll.all().map(dtoOf),
    get,
    archive,

    async remove(id) {
      const project = selectOne.get(id);
      if (project?.status === 'error') await this.removeFailed(id);
      else archive(id);
    },

    async update(id, rawInput, userId) {
      const input = updateProjectInputSchema.parse(rawInput);
      editable(id);
      if (input.name !== undefined) {
        try {
          slugify(input.name);
        } catch (error) {
          if (error instanceof PathError) {
            throw new ProjectError('invalid_name', 'name has no letters or digits');
          }
          throw error;
        }
        if (nameOwner.get(id, input.name)) {
          throw new ProjectError('name_taken', 'another project has that name');
        }
      }
      // Fail fast before asking GitHub; checked again after it, when nothing awaits anymore.
      assertIdle(id);
      const newToken = resolveToken(deps.tokens, userId, input);
      if (newToken) {
        await github.verifyPushAccess(parseGitHubRepoUrl(editable(id).repo_url), newToken.token);
      }
      // Synchronous from here: no turn or publish can start between the checks and the write.
      const project = editable(id);
      assertIdle(id);
      if (input.name !== undefined && nameOwner.get(id, input.name)) {
        throw new ProjectError('name_taken', 'another project has that name');
      }
      const before = dtoOf(project);
      db.transaction(() => {
        if (newToken) {
          const secret = vault.encrypt(newToken.token, id);
          updateCredential.run(
            secret.ciphertext,
            secret.iv,
            secret.authTag,
            secret.keyVersion,
            newToken.tokenId,
            id,
          );
        }
        updateSettings.run({
          id,
          name: input.name ?? project.name,
          coolifyAppUuid:
            input.coolifyAppUuid === undefined ? project.coolify_app_uuid : input.coolifyAppUuid,
          previewBranch: input.previewBranch ?? project.preview_branch,
          workflowMode: input.workflowMode ?? project.workflow_mode,
          repoRole: input.repoRole ?? project.repo_role,
        });
      })();
      const after = mustGet(id);
      if (after.repos.length > 1) {
        // The repo map Claude reads shows the principal's role and preview branch.
        void workspace.refresh(id, { graph: false }).catch(() => undefined);
      }
      try {
        deps.onUpdated?.(before, after);
      } catch {
        // The edit is saved; a failing listener must not turn it into an error.
      }
      return after;
    },

    async purge(id, confirm) {
      const check = () => {
        const project = selectOne.get(id);
        if (!project) throw new ProjectError('project_not_found', 'project not found');
        if (project.status === 'creating') {
          throw new ProjectError('project_creating', 'the project is still being created');
        }
        return project;
      };
      const first = check();
      if (confirm.trim() !== first.name.trim()) {
        throw new ProjectError('confirm_mismatch', 'the confirmation is not the project name');
      }
      assertIdle(id);

      const job = async (): Promise<void> => {
        const project = check();
        const info: PurgeInfo = {
          projectId: id,
          slug: project.slug,
          repoIds: repoStore.list(id).map((repo) => repo.id),
          claudeSessionIds: claudeSessionsOf.all(id).map((row) => row.claude_session_id),
        };
        // Folders first: if one cannot be removed the project stays and the delete can be
        // retried. rm removes a symlink itself, never its target.
        await rm(paths.projectDir(project.slug), { recursive: true, force: true });
        await rm(paths.trashDir(project.slug), { recursive: true, force: true });
        try {
          await deps.onPurge?.(info);
        } catch (error) {
          deps.onCleanupError?.(id, error);
        }
        // Chats, messages, runs, history, repos, tokens and shares go with the row (cascade).
        deleteAnyProject.run(id);
        deps.onArchived?.(id);
      };
      if (deps.queue?.enqueue) await deps.queue.enqueue(id, job).promise;
      else await job();
    },

    async removeFailed(id) {
      const project = selectOne.get(id);
      if (!project || project.status === 'archived') {
        throw new ProjectError('project_not_found', 'project not found');
      }
      if (project.status !== 'error') {
        throw new ProjectError('project_not_failed', 'only failed projects can be deleted');
      }
      // Folder first: if it cannot be removed, the row stays and the delete can be retried.
      // projectDir validates the slug; rm removes a symlink itself, never its target.
      await rm(paths.projectDir(project.slug), { recursive: true, force: true });
      deleteProject.run(id);
    },

    async create(rawInput, userId) {
      const input = createProjectInputSchema.parse(rawInput);

      let slug: string;
      try {
        slug = slugify(input.name);
      } catch (error) {
        if (error instanceof PathError) {
          throw new ProjectError('invalid_name', 'name has no letters or digits');
        }
        throw error;
      }
      const owner = slugOwner.get(slug);
      if (owner) {
        throw owner.status === 'archived'
          ? new ProjectError('slug_archived', 'an archived project has this slug')
          : new ProjectError('slug_taken', 'a project with this slug already exists');
      }
      const dir = paths.projectDir(slug);
      if (existsSync(dir)) {
        throw new ProjectError('folder_exists', 'the project folder already exists');
      }

      const repo = parseGitHubRepoUrl(input.repoUrl);
      const main = resolveToken(deps.tokens, userId, input);
      // The schema asks for one of the two.
      if (!main) throw new GitHubError('invalid_token', 'no token');
      await verifyOrCreateRepo(github, repo, main.token, input.createIfMissing, deps.ensureRepo);

      // Extra repos (F5): each one checked before anything is written. A missing token
      // reuses the principal's; push access is still checked on that repo.
      const extras: {
        cloneUrl: string;
        folder: string;
        token: string;
        githubTokenId: string | null;
        role: WorkspaceRepo['role'];
        previewBranch: string;
        coolifyAppUuid: string | null;
      }[] = [];
      for (const [index, extra] of input.repos.entries()) {
        const field = (name: string) => `repos.${index}.${name}`;
        let extraRepo: ReturnType<typeof parseGitHubRepoUrl>;
        try {
          extraRepo = parseGitHubRepoUrl(extra.repoUrl);
        } catch (error) {
          if (error instanceof GitHubError) throw new FieldError(error, field('repoUrl'));
          throw error;
        }
        const seen = [repo.cloneUrl, ...extras.map((e) => e.cloneUrl)];
        if (seen.includes(extraRepo.cloneUrl)) {
          throw new FieldError(
            new RepoError('repo_duplicate', 'the repo is already in the project'),
            field('repoUrl'),
          );
        }
        const folder = extra.folder ?? folderFromRepoUrl(extraRepo.cloneUrl);
        try {
          // The principal is not cloned yet: its own folders are checked at clone time.
          checkFolder(
            folder,
            dir,
            extras.map((e) => e.folder),
          );
        } catch (error) {
          if (error instanceof RepoError) throw new FieldError(error, field('folder'));
          throw error;
        }
        let own: { token: string; tokenId: string | null };
        try {
          own = resolveToken(deps.tokens, userId, extra) ?? main;
          await verifyOrCreateRepo(
            github,
            extraRepo,
            own.token,
            extra.createIfMissing,
            deps.ensureRepo,
          );
        } catch (error) {
          if (error instanceof GitHubError) {
            const onUrl =
              error.code === 'repo_not_found' ||
              error.code === 'invalid_url' ||
              error.code === 'owner_not_found' ||
              error.code === 'repo_name_rejected';
            throw new FieldError(error, field(onUrl ? 'repoUrl' : 'token'));
          }
          throw error;
        }
        extras.push({
          cloneUrl: extraRepo.cloneUrl,
          folder,
          token: own.token,
          githubTokenId: own.tokenId,
          role: extra.role,
          previewBranch: extra.previewBranch,
          coolifyAppUuid: extra.coolifyAppUuid ?? null,
        });
      }

      // With extra repos the project is a folder of repos side by side (F18): the first one
      // gets a folder too. A project with one repo keeps it at the project folder.
      const principalFolder =
        extras.length > 0
          ? pickPrincipalFolder(
              repo.cloneUrl,
              extras.map((e) => e.folder),
            )
          : null;
      const id = randomUUID();
      const secret = vault.encrypt(main.token, id);
      try {
        db.transaction(() => {
          insertProject.run({
            id,
            slug,
            name: input.name,
            repoUrl: repo.cloneUrl,
            previewBranch: input.previewBranch,
            coolifyAppUuid: input.coolifyAppUuid ?? null,
            workflowMode: input.workflowMode,
            repoRole: input.repoRole,
            principalFolder,
          });
          for (const extra of extras) {
            repoStore.insert({
              id: randomUUID(),
              projectId: id,
              slug: extra.folder,
              role: extra.role,
              repoUrl: extra.cloneUrl,
              previewBranch: extra.previewBranch,
              coolifyAppUuid: extra.coolifyAppUuid,
              token: extra.token,
              githubTokenId: extra.githubTokenId,
            });
          }
          insertCredential.run(
            randomUUID(),
            id,
            secret.ciphertext,
            secret.iv,
            secret.authTag,
            secret.keyVersion,
            main.tokenId,
          );
        })();
      } catch (error) {
        if (
          error instanceof Error &&
          /UNIQUE constraint failed: projects\.slug/.test(error.message)
        ) {
          throw new ProjectError('slug_taken', 'a project with this slug already exists');
        }
        throw error;
      }

      const { token } = main;
      const ready = bootstrap({
        dir,
        resolve: (relativePath) => paths.resolveInProject(slug, relativePath),
        cloneUrl: repo.cloneUrl,
        token,
        projectName: input.name,
        author,
        workflowMode: input.workflowMode,
        ...(principalFolder !== null ? { folder: principalFolder } : {}),
      }).then(
        async (result) => {
          setBase.run(result.headCommit, id);
          // The extra repos clone after the first repo, each in its own folder. One
          // that fails stays in error; the project is ready anyway and can remove it.
          const pending = repoStore.list(id).filter((r) => !r.principal);
          if (pending.length > 0) {
            for (const extra of pending) await workspace.cloneExtra(id, extra.id);
            await workspace.refresh(id).catch((error: unknown) => {
              deps.onBootstrapError?.(id, error);
            });
          }
          setStatus.run('ready', null, id);
          return mustGet(id);
        },
        (error: unknown) => {
          deps.onBootstrapError?.(id, error);
          const message = error instanceof Error ? error.message : String(error);
          setStatus.run('error', redact(message, [token]).slice(0, 2000), id);
          return mustGet(id);
        },
      );

      return { project: mustGet(id), ready };
    },
  };
}
