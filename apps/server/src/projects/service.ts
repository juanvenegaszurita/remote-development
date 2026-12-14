import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import type { Database } from 'better-sqlite3';
import type { CreateProjectInput, ProjectDto, UpdateProjectInput } from '@devpod/shared';
import { createProjectInputSchema, updateProjectInputSchema } from '@devpod/shared';
import { parseGitHubRepoUrl, type GitHubClient } from '../credentials/github.js';
import type { Vault } from '../credentials/vault.js';
import { redact } from '../git/exec.js';
import type { TurnQueue } from '../agent/queue.js';
import type { BootstrapInput, BootstrapResult, GitAuthor } from './bootstrap.js';
import { PathError, slugify, type ProjectPaths } from './paths.js';
import { createRepoStore, repoDto, type WorkspaceRepo } from './repos.js';

export type ProjectErrorCode =
  | 'invalid_name'
  | 'slug_taken'
  | 'slug_archived'
  | 'folder_exists'
  | 'project_not_found'
  | 'project_not_failed'
  | 'project_creating'
  | 'project_busy'
  | 'name_taken';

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
  github: GitHubClient;
  bootstrap: (input: BootstrapInput) => Promise<BootstrapResult>;
  author: GitAuthor;
  onBootstrapError?: (projectId: string, error: unknown) => void;
  /** Turns and git jobs of each project: a busy project is not archived. */
  queue?: Pick<TurnQueue, 'isBusy' | 'waiting'>;
  /** After archiving: close the project's chats. */
  onArchived?: (projectId: string) => void;
  /** After an edit (the server restarts the deploy status if the Coolify app changed). */
  onUpdated?: (before: ProjectDto, after: ProjectDto) => void;
}

export interface CreatedProject {
  project: ProjectDto;
  /** Settles when the folder is ready or failed; never rejects. */
  ready: Promise<ProjectDto>;
}

export interface ProjectService {
  list(): ProjectDto[];
  get(id: string): ProjectDto | undefined;
  create(input: CreateProjectInput): Promise<CreatedProject>;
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
  /** DELETE /api/projects/:id: removeFailed for a failed project, archive for a ready one. */
  remove(id: string): Promise<void>;
  /**
   * PATCH /api/projects/:id on a ready project. A new token is checked against GitHub
   * (push permission on the same repo) before it replaces the stored one.
   */
  update(id: string, input: UpdateProjectInput): Promise<ProjectDto>;
}

interface ProjectRow {
  id: string;
  slug: string;
  name: string;
  repo_url: string;
  preview_branch: string;
  coolify_app_uuid: string | null;
  workflow_mode: ProjectDto['workflowMode'];
  status: ProjectDto['status'];
  status_detail: string | null;
  created_at: string;
}

const COLUMNS = `id, slug, name, repo_url, preview_branch, coolify_app_uuid, workflow_mode,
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
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE project_id = ?`,
  );
  const updateSettings = db.prepare(
    `UPDATE projects SET name = @name, coolify_app_uuid = @coolifyAppUuid,
       preview_branch = @previewBranch, workflow_mode = @workflowMode, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE id = @id AND status = 'ready'`,
  );
  const nameOwner = db.prepare<[string, string], { id: string }>(
    `SELECT id FROM projects
     WHERE status != 'archived' AND id != ? AND lower(trim(name)) = lower(?) LIMIT 1`,
  );
  const insertProject = db.prepare(
    `INSERT INTO projects (id, slug, name, repo_url, preview_branch, coolify_app_uuid, workflow_mode)
     VALUES (@id, @slug, @name, @repoUrl, @previewBranch, @coolifyAppUuid, @workflowMode)`,
  );
  const insertCredential = db.prepare(
    `INSERT INTO credentials (id, project_id, ciphertext, iv, auth_tag, key_version)
     VALUES (?, ?, ?, ?, ?, ?)`,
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

    async update(id, rawInput) {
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
      if (input.token !== undefined) {
        await github.verifyPushAccess(parseGitHubRepoUrl(editable(id).repo_url), input.token);
      }
      // Synchronous from here: no turn or publish can start between the checks and the write.
      const project = editable(id);
      assertIdle(id);
      if (input.name !== undefined && nameOwner.get(id, input.name)) {
        throw new ProjectError('name_taken', 'another project has that name');
      }
      const before = dtoOf(project);
      const token = input.token;
      db.transaction(() => {
        if (token !== undefined) {
          const secret = vault.encrypt(token, id);
          updateCredential.run(secret.ciphertext, secret.iv, secret.authTag, secret.keyVersion, id);
        }
        updateSettings.run({
          id,
          name: input.name ?? project.name,
          coolifyAppUuid:
            input.coolifyAppUuid === undefined ? project.coolify_app_uuid : input.coolifyAppUuid,
          previewBranch: input.previewBranch ?? project.preview_branch,
          workflowMode: input.workflowMode ?? project.workflow_mode,
        });
      })();
      const after = mustGet(id);
      try {
        deps.onUpdated?.(before, after);
      } catch {
        // The edit is saved; a failing listener must not turn it into an error.
      }
      return after;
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

    async create(rawInput) {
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
      await github.verifyPushAccess(repo, input.token);

      const id = randomUUID();
      const secret = vault.encrypt(input.token, id);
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
          });
          insertCredential.run(
            randomUUID(),
            id,
            secret.ciphertext,
            secret.iv,
            secret.authTag,
            secret.keyVersion,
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

      const token = input.token;
      const ready = bootstrap({
        dir,
        resolve: (relativePath) => paths.resolveInProject(slug, relativePath),
        cloneUrl: repo.cloneUrl,
        token,
        projectName: input.name,
        author,
        workflowMode: input.workflowMode,
      }).then(
        (result) => {
          setBase.run(result.headCommit, id);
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
