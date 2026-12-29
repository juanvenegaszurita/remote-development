import { createHash, randomUUID } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { CommitMessageSuggester } from '../agent/suggest.js';
import type { Vault } from '../credentials/vault.js';
import { redact } from '../git/exec.js';
import { PublishError, publishProject, type PublishErrorCode } from '../git/publish.js';
import {
  MAIN_REPO_ID,
  type DiffSummary,
  type FileChange,
  type FileDiff,
  type Provider,
  type PublishRecord,
  type RepoPublishResult,
  type RepoSyncResult,
  type SyncResult,
} from '@devpod/shared';
import type { TurnQueue } from '../agent/queue.js';
import { DiffError, diffSummary, discardChanges, fileDiff } from '../git/diff.js';
import { openProjectGit, UnsafeRepoError } from '../git/project.js';
import { currentBranch, GitOpError, inProgress, isDirty, rebaseOnto } from '../git/branches.js';
import { containsCommit, fetchUpstream, SyncError } from '../git/sync.js';
import { createGitOps, gitOpText, rebasePrompt, type GitOps } from './gitOps.js';
import type { ProjectPaths } from './paths.js';
import { createRepoStore, type WorkspaceRepo } from './repos.js';

export type ChangesErrorCode =
  | 'project_not_found'
  | 'project_not_ready'
  | 'project_busy'
  | 'file_not_changed'
  | 'base_missing'
  | 'unsafe_repo'
  | 'changed_since_review'
  | 'publish_unavailable'
  | 'repo_not_found'
  | 'suggest_failed';

export class ChangesError extends Error {
  override name = 'ChangesError';
  constructor(
    readonly code: ChangesErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface ProjectChanges {
  /**
   * What changed since the last publish. While Claude works, the one measured after the
   * last turn (git never runs on the folder while a turn runs).
   */
  summary(projectId: string): Promise<DiffSummary>;
  /** Measures again. Only from inside the project's queue slot (afterTurn). */
  refreshInSlot(projectId: string): Promise<DiffSummary>;
  /** The patch of one file of the summary. */
  file(projectId: string, path: string): Promise<FileDiff>;
  /**
   * Drops every change since the last publish, if they are still the reviewed `version`.
   * With `repo`, only that repo's (and `version` is the repo's).
   */
  discard(projectId: string, version: string, repo?: string): Promise<DiffSummary>;
  /**
   * Commits the reviewed changes (if still `version`) and pushes them to the preview branch,
   * in every repo with changes (or only `repo`), each with its own token. Repos are not
   * pushed atomically: each one's outcome is in `repos`. When only one repo had changes,
   * its failure is thrown: PublishError for git outcomes (nothing to publish, diverged
   * branch, rejected...).
   */
  publish(
    projectId: string,
    input: { version: string; message: string; repo?: string | undefined },
  ): Promise<{
    commit: string | null;
    branch: string;
    diff: DiffSummary;
    repos?: RepoPublishResult[];
  }>;
  /**
   * Brings each repo's preview branch from GitHub (F8-01). What applies by itself (nothing
   * local missing on GitHub) is applied here; when both sides have commits, a chat turn
   * asks Claude to merge `origin/<branch>` and solve the conflicts. When only one repo
   * could be read, its failure is thrown.
   */
  sync(projectId: string): Promise<SyncResult>;
  /** The git menu of the Changes tab (F42): branches, pull, push, rebase, stash. */
  git: GitOps;
  /** A commit message Claude suggests for the current changes. */
  suggestMessage(projectId: string): Promise<string>;
  /** The project's publishes, newest first (failed ones too). */
  history(projectId: string, limit?: number): PublishRecord[];
}

const FAILURE_TEXT: Record<PublishErrorCode, string> = {
  nothing_to_publish: 'No había cambios para publicar',
  invalid_branch: 'La rama de preview no es un nombre válido',
  invalid_message: 'El mensaje del commit no es válido',
  preview_diverged: 'La rama en GitHub tiene commits que no están aquí (no se forzó)',
  push_rejected: 'GitHub rechazó el push',
  push_failed: 'No se pudo subir a GitHub',
};

/** History text of a failure that was not git's (no token...). */
const OTHER_FAILURE_TEXT: Partial<Record<ChangesErrorCode, string>> = {
  publish_unavailable: 'El repo no tiene un token de GitHub guardado',
  base_missing: 'No se encontró el último commit publicado del repo',
  unsafe_repo: 'La configuración de git del repo tiene algo que el servidor no ejecuta',
};

/** Text of the changes sent to Claude for the commit message suggestion. */
const SUGGEST_CONTEXT_BYTES = 24 * 1024;

export interface ProjectChangesDeps {
  db: Database;
  paths: ProjectPaths;
  /** The turn queue: git on a project folder runs in its slot, never beside a turn. */
  queue: TurnQueue;
  /** After discard (and publish): tell the open chats. */
  onChanged?: (projectId: string, diff: DiffSummary) => void;
  /** For Publish: the project token is decrypted only for the push. */
  vault?: Vault;
  author?: { name: string; email: string };
  suggest?: CommitMessageSuggester;
  /** After each successful push, with the repo pushed (MAIN_REPO_ID for the principal). */
  onPublished?: (projectId: string, commit: string, repo: string) => void;
  /**
   * After a successful push, in the project's queue slot: the graph Claude queries follows
   * what was published. Its errors go to onError; the publish already succeeded.
   */
  rebuildGraph?: (projectDir: string) => Promise<void>;
  onError?: (error: unknown, context: string) => void;
  /**
   * Starts a conversation of the project with `prompt` as its first message; `afterTurn`
   * runs in the queue slot when Claude finishes. Returns the session id.
   */
  startTurn?: (
    projectId: string,
    title: string,
    prompt: string,
    afterTurn: () => Promise<void>,
    /** Who solves it: the provider of the conversation (Claude by default). */
    provider?: Provider,
  ) => string;
}

/** A repo whose GitHub branch Claude has to merge. */
export interface PendingMerge {
  /** '' when the repo is the project folder. */
  path: string;
  branch: string;
  behind: number;
}

/** The message that asks Claude to merge GitHub's commits (Spanish, like the chat). */
export function mergePrompt(merges: readonly PendingMerge[]): string {
  const lines = merges.map((m) => {
    const where =
      m.path === '' ? 'En la carpeta del proyecto' : `En el repo de la carpeta \`${m.path}/\``;
    const commits = m.behind === 1 ? '1 commit nuevo' : `${m.behind} commits nuevos`;
    return `- ${where}: \`git merge --no-edit origin/${m.branch}\` (${commits} en GitHub).`;
  });
  return [
    'Traje de GitHub la rama de preview y no se puede aplicar sola: en GitHub hay commits que no están aquí y aquí hay trabajo que no está en GitHub.',
    '',
    ...lines,
    '',
    'Para cada uno:',
    '1. Si hay cambios sin commit que impidan el merge, haz commit de ellos primero.',
    '2. Haz el merge. Si hay conflictos, resuélvelos entendiendo qué buscaba cada lado (conserva los dos cuando se pueda), quita todos los marcadores de conflicto y termina con `git add` y `git commit --no-edit`.',
    '3. Corre los tests o el build del proyecto si los tiene.',
    '',
    'No hagas push ni uses `git pull` o `git fetch`: GitHub no es accesible desde aquí y su rama ya está en `origin/`. Al final resume qué conflictos hubo, cómo los resolviste y si alguno necesita que yo decida.',
  ].join('\n');
}

const SYNC_FAILURE_TEXT: Record<SyncError['code'], string> = {
  fetch_rejected: 'GitHub no dejó leer el repo (¿token sin acceso?)',
  fetch_failed: 'No se pudo leer la rama en GitHub',
};

interface ProjectRow {
  slug: string;
  status: string;
}

/** One repo of the project with its changes (paths relative to the repo). */
interface RepoChanges {
  repo: WorkspaceRepo;
  dir: string;
  summary: DiffSummary;
}

/** The changes of every repo, and what the PWA sees of them together. */
interface Measured {
  combined: DiffSummary;
  parts: RepoChanges[];
}

/** Path of a repo's file in the project: inside its folder ('' when the repo is the project). */
const inProject = (repo: WorkspaceRepo, path: string) =>
  repo.path === '' ? path : `${repo.path}/${path}`;

function combine(parts: RepoChanges[]): DiffSummary {
  const [first] = parts;
  if (!first) throw new ChangesError('project_not_found', 'project has no repos');
  // A single repo at the project folder: exactly the summary it had before workspaces.
  if (parts.length === 1 && first.repo.path === '') return first.summary;
  const files: FileChange[] = parts.flatMap(({ repo, summary }) =>
    summary.files.map((file) =>
      repo.path === ''
        ? file
        : {
            ...file,
            path: inProject(repo, file.path),
            oldPath: file.oldPath === null ? null : inProject(repo, file.oldPath),
            repo: repo.id,
          },
    ),
  );
  const version = createHash('sha256')
    .update(parts.map((p) => `${p.repo.id}:${p.summary.version}`).join('\n'))
    .digest('hex')
    .slice(0, 40);
  return {
    base: first.summary.base,
    version,
    files,
    additions: parts.reduce((n, p) => n + p.summary.additions, 0),
    deletions: parts.reduce((n, p) => n + p.summary.deletions, 0),
    repos: parts.map(({ repo, summary }) => ({
      repo: repo.id,
      path: repo.path,
      base: summary.base,
      version: summary.version,
      files: summary.files.length,
      additions: summary.additions,
      deletions: summary.deletions,
    })),
  };
}

export function createProjectChanges(deps: ProjectChangesDeps): ProjectChanges {
  const { db, paths, queue } = deps;
  const store = createRepoStore(db, deps.vault);
  const project = db.prepare<[string], ProjectRow>(
    'SELECT slug, status FROM projects WHERE id = ?',
  );
  const recordPublish = db.prepare<
    [string, string, string | null, string, string | null, string, string, string | null]
  >(
    `INSERT INTO publishes (id, project_id, repo_id, branch, commit_sha, message, status, error)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  // The feature a Spec-Driven project worked on last: Publish pushes its branch too.
  const featureBranch = db.prepare<[string], { branch: string }>(
    `SELECT branch FROM workflow_runs WHERE project_id = ? AND branch IS NOT NULL
     ORDER BY updated_at DESC, rowid DESC LIMIT 1`,
  );
  const publishes = db.prepare<
    [string, number],
    {
      id: string;
      branch: string;
      commit_sha: string | null;
      message: string;
      status: PublishRecord['status'];
      error: string | null;
      deploy_status: PublishRecord['deployStatus'];
      created_at: string;
      repo_id: string | null;
      repo_slug: string | null;
      pinned_sha: string | null;
    }
  >(
    `SELECT p.id, p.branch, p.commit_sha, p.message, p.status, p.error, p.deploy_status,
            p.created_at, p.repo_id, r.slug AS repo_slug, d.commit_sha AS pinned_sha
     FROM publishes p LEFT JOIN project_repos r ON r.id = p.repo_id
     LEFT JOIN deploy_pins d ON d.project_id = p.project_id AND d.repo_id = COALESCE(p.repo_id, 'main')
     WHERE p.project_id = ? ORDER BY p.created_at DESC, p.rowid DESC LIMIT ?`,
  );
  const cache = new Map<string, Measured>();

  function mustReady(projectId: string) {
    const row = project.get(projectId);
    if (!row || row.status === 'archived') {
      throw new ChangesError('project_not_found', 'project not found');
    }
    if (row.status !== 'ready') throw new ChangesError('project_not_ready', 'project not ready');
    const slug = row.slug;
    return {
      row,
      dir: paths.projectDir(slug),
      resolve: (relativePath: string) => paths.resolveInProject(slug, relativePath),
    };
  }

  /** Jobs of this service in the queue, per project (short git reads and writes). */
  const own = new Map<string, number>();
  /** A turn of Claude is running or waiting: anything in the queue that is not ours. */
  const busy = (projectId: string) =>
    (queue.isBusy(projectId) ? 1 : 0) + queue.waiting(projectId).length > (own.get(projectId) ?? 0);

  /**
   * Runs `work` in the project's queue slot. Waits behind other git jobs of this service
   * (they are short) but refuses instead of waiting behind a turn.
   */
  async function exclusive<T>(projectId: string, work: () => Promise<T>): Promise<T> {
    mustReady(projectId);
    if (busy(projectId)) throw new ChangesError('project_busy', 'a turn is running');
    own.set(projectId, (own.get(projectId) ?? 0) + 1);
    try {
      return await queue.enqueue(projectId, work).promise;
    } catch (error) {
      throw translate(error);
    } finally {
      const left = (own.get(projectId) ?? 1) - 1;
      if (left === 0) own.delete(projectId);
      else own.set(projectId, left);
    }
  }

  function translate(error: unknown): unknown {
    if (error instanceof DiffError) {
      return new ChangesError('base_missing', 'the base commit no longer exists');
    }
    if (error instanceof UnsafeRepoError) return new ChangesError('unsafe_repo', error.message);
    return error;
  }

  /** Every ready repo of the project with its changes, each against its own base. */
  async function measureAll(projectId: string): Promise<Measured> {
    const p = mustReady(projectId);
    const parts: RepoChanges[] = [];
    for (const repo of store.list(projectId)) {
      // A repo still cloning (or whose clone failed) has nothing to review yet.
      if (!repo.principal && repo.status !== 'ready') continue;
      const dir = await p.resolve(repo.path);
      // Projects created before base_commit existed start from their HEAD.
      const summary = await diffSummary(dir, repo.baseCommit ?? 'HEAD', (path) =>
        p.resolve(inProject(repo, path)),
      );
      parts.push({ repo, dir, summary });
    }
    const measured = { combined: combine(parts), parts };
    cache.set(projectId, measured);
    return measured;
  }

  const measure = async (projectId: string) => (await measureAll(projectId)).combined;

  function partOf(measured: Measured, repoId: string): RepoChanges {
    const part = measured.parts.find((p) => p.repo.id === repoId);
    if (!part) throw new ChangesError('repo_not_found', 'no such repo in the project');
    return part;
  }

  /** Why a repo failed to publish, for the history and the PWA: Spanish, no token. */
  function failureText(error: unknown, secrets: string[]): string {
    const detail =
      error instanceof GitOpError
        ? gitOpText(error)
        : error instanceof SyncError
          ? `${SYNC_FAILURE_TEXT[error.code]}${error.message ? `: ${redact(error.message, secrets)}` : ''}`
          : error instanceof PublishError
            ? `${FAILURE_TEXT[error.code]}${
                error.code === 'push_failed' || error.code === 'push_rejected'
                  ? `: ${redact(error.message, secrets)}`
                  : ''
              }`
            : error instanceof ChangesError
              ? (OTHER_FAILURE_TEXT[error.code] ?? 'Error')
              : error instanceof Error
                ? redact(error.message, secrets)
                : 'error';
    return detail.slice(0, 1000);
  }

  /**
   * "Traer" (F8-01) and the pull of the git menu (F42): reads a GitHub branch of every repo
   * (or of `options.repo`), the preview one unless `options.branch` says another, and brings it
   * into the current branch. What applies by itself (nothing local missing on GitHub) is applied
   * here. When both sides have commits, `merge` asks the AI, in a chat turn, to merge
   * `origin/<branch>`; `rebase` puts the local commits on top of it here and leaves to the AI
   * only the conflicts. When only one repo could be read, its failure is thrown.
   */
  async function syncRepos(
    projectId: string,
    options: {
      repo?: string | undefined;
      branch?: string | undefined;
      mode: 'merge' | 'rebase';
      provider?: Provider | undefined;
    },
  ): Promise<SyncResult> {
    const p = mustReady(projectId);
    const { mode } = options;
    if (!deps.vault || !store.get(projectId, MAIN_REPO_ID)) {
      throw new ChangesError('publish_unavailable', 'no token to read GitHub');
    }
    const author = deps.author;
    if (mode === 'rebase' && !author) {
      throw new ChangesError('publish_unavailable', 'publishing is not configured');
    }
    const outcome = await exclusive(projectId, async () => {
      const results: RepoSyncResult[] = [];
      const merges: (PendingMerge & {
        repoId: string;
        dir: string;
        upstream: string;
        preview: boolean;
      })[] = [];
      let lastError: unknown;
      const chosen = store
        .list(projectId)
        .filter((repo) => options.repo === undefined || repo.id === options.repo);
      if (chosen.length === 0) throw new GitOpError('repo_not_found', 'no such repo');
      for (const repo of chosen) {
        if (!repo.principal && repo.status !== 'ready') continue;
        const branch = options.branch ?? repo.previewBranch;
        const preview = branch === repo.previewBranch;
        const secrets: string[] = [];
        try {
          const dir = await p.resolve(repo.path);
          let token: string;
          try {
            token = store.token(projectId, repo.id);
          } catch {
            throw new ChangesError('publish_unavailable', 'the repo has no token');
          }
          secrets.push(token);
          if (mode === 'rebase') {
            // A rebase needs a quiet folder: say so before reading anything from GitHub.
            if ((await inProgress(dir)) !== 'clean') {
              throw new GitOpError('operation_in_progress', 'a rebase or merge is half done');
            }
            if (await isDirty(dir)) throw new GitOpError('dirty_tree', 'pending changes');
          }
          const found = await fetchUpstream({ dir, remoteUrl: repo.repoUrl, branch, token });
          const { upstream } = found;
          let status: RepoSyncResult['status'] = found.status;
          if (found.status === 'needs_merge' && upstream !== null && mode === 'rebase' && author) {
            if ((await rebaseOnto(dir, upstream, author)) === 'done') status = 'rebased';
          }
          // GitHub's preview commit is all here: the diff starts there, so it shows only what
          // GitHub lacks (the server fetched it: the AI cannot pick this base).
          if (
            upstream !== null &&
            preview &&
            (status === 'up_to_date' || status === 'fast_forwarded' || status === 'rebased') &&
            repo.baseCommit !== upstream
          ) {
            store.setBase(projectId, repo.id, upstream);
          }
          if (status === 'needs_merge' && upstream !== null) {
            merges.push({
              repoId: repo.id,
              dir,
              upstream,
              path: repo.path,
              branch,
              behind: found.behind,
              preview,
            });
          }
          results.push({
            repo: repo.id,
            path: repo.path,
            branch,
            status,
            upstream,
            behind: found.behind,
            error: null,
          });
        } catch (error) {
          lastError = translate(error);
          results.push({
            repo: repo.id,
            path: repo.path,
            branch,
            status: 'failed',
            upstream: null,
            behind: 0,
            error: failureText(lastError, secrets),
          });
        }
      }
      if (results.length === 1 && lastError !== undefined) throw lastError;
      return { results, merges, diff: await measure(projectId) };
    });
    deps.onChanged?.(projectId, outcome.diff);
    let sessionId: string | null = null;
    const { startTurn } = deps;
    if (outcome.merges.length > 0 && startTurn) {
      const { merges } = outcome;
      const rebasing = mode === 'rebase';
      let prompt: string;
      if (rebasing) {
        const entries = [];
        for (const merge of merges) {
          const here = await currentBranch(await openProjectGit(merge.dir));
          entries.push({
            path: merge.path,
            branch: here ?? 'HEAD',
            onto: `origin/${merge.branch}`,
          });
        }
        prompt = rebasePrompt(entries);
      } else {
        prompt = mergePrompt(merges);
      }
      sessionId = startTurn(
        projectId,
        rebasing ? 'Rebase con conflictos' : 'Traer cambios de GitHub',
        prompt,
        async () => {
          // The AI finished: GitHub's commit is in HEAD, so the diff starts there.
          for (const merge of merges) {
            if (!merge.preview) continue;
            const done = !rebasing || (await inProgress(merge.dir)) === 'clean';
            if (done && (await containsCommit(merge.dir, merge.upstream))) {
              store.setBase(projectId, merge.repoId, merge.upstream);
            }
          }
        },
        options.provider,
      );
    }
    return { repos: outcome.results, sessionId, diff: outcome.diff };
  }

  const gitOps = createGitOps({
    store,
    author: deps.author,
    mustReady,
    exclusive,
    measure,
    token: (projectId, repoId) => store.token(projectId, repoId),
    syncRepos,
    startTurn: deps.startTurn,
    pushedPreview: (projectId, repo, commit) => {
      recordPublish.run(
        randomUUID(),
        projectId,
        repo.principal ? null : repo.id,
        repo.previewBranch,
        commit,
        'Push de la rama de preview desde el menú Git',
        'pushed',
        null,
      );
      deps.onPublished?.(projectId, commit, repo.id);
    },
    onChanged: (projectId, diff) => deps.onChanged?.(projectId, diff),
  });

  return {
    async summary(projectId) {
      mustReady(projectId);
      const cached = cache.get(projectId);
      if (busy(projectId) && cached) return cached.combined;
      return exclusive(projectId, () => measure(projectId));
    },

    async refreshInSlot(projectId) {
      try {
        return await measure(projectId);
      } catch (error) {
        cache.delete(projectId);
        throw translate(error);
      }
    },

    async file(projectId, path) {
      const p = mustReady(projectId);
      // The path from the request goes through paths.ts first; then it must be a change.
      await p.resolve(path);
      return exclusive(projectId, async () => {
        const measured = await measureAll(projectId);
        for (const { repo, dir, summary } of measured.parts) {
          const change = summary.files.find((f) => inProject(repo, f.path) === path);
          if (change) return { ...(await fileDiff(dir, summary.base, change)), path };
        }
        throw new ChangesError('file_not_changed', 'file has no changes');
      });
    },

    async discard(projectId, version, repoId) {
      const after = await exclusive(projectId, async () => {
        const measured = await measureAll(projectId);
        const targets = repoId === undefined ? measured.parts : [partOf(measured, repoId)];
        const reviewed =
          repoId === undefined ? measured.combined.version : targets[0]?.summary.version;
        if (reviewed !== version) {
          throw new ChangesError('changed_since_review', 'changes differ from the reviewed ones');
        }
        // `git clean` without -x keeps ignored files: the other repos' folders stay.
        for (const part of targets) await discardChanges(part.dir, part.summary.base);
        return measure(projectId);
      });
      deps.onChanged?.(projectId, after);
      return after;
    },

    async publish(projectId, input) {
      const p = mustReady(projectId);
      const { vault, author } = deps;
      if (!vault || !author || !store.get(projectId, MAIN_REPO_ID)) {
        throw new ChangesError('publish_unavailable', 'publishing is not configured');
      }
      const feature = featureBranch.get(projectId)?.branch;
      const outcome = await exclusive(projectId, async () => {
        const measured = await measureAll(projectId);
        const chosen = input.repo === undefined ? measured.parts : [partOf(measured, input.repo)];
        const reviewed =
          input.repo === undefined ? measured.combined.version : chosen[0]?.summary.version;
        if (reviewed !== input.version) {
          throw new ChangesError('changed_since_review', 'changes differ from the reviewed ones');
        }
        const targets = chosen.filter((part) => part.summary.files.length > 0);
        if (targets.length === 0) {
          throw new PublishError('nothing_to_publish', 'nothing to publish');
        }
        const results: RepoPublishResult[] = [];
        let lastError: unknown;
        // One after the other, each from its own clean repo and with its own token. A repo
        // that fails does not stop the others: what was pushed stays pushed.
        for (const { repo, dir, summary } of targets) {
          const branch = repo.previewBranch;
          const secrets: string[] = [];
          try {
            let token: string;
            try {
              // Decrypted right before the push and dropped with this scope.
              token = store.token(projectId, repo.id);
            } catch {
              throw new ChangesError('publish_unavailable', 'the repo has no token');
            }
            secrets.push(token);
            const pushed = await publishProject({
              dir,
              base: summary.base,
              message: input.message,
              author,
              remoteUrl: repo.repoUrl,
              branch,
              featureBranch: feature,
              token,
            });
            store.setBase(projectId, repo.id, pushed.commit);
            recordPublish.run(
              randomUUID(),
              projectId,
              repo.principal ? null : repo.id,
              branch,
              pushed.commit,
              input.message,
              'pushed',
              null,
            );
            results.push({
              repo: repo.id,
              path: repo.path,
              branch,
              status: 'pushed',
              commit: pushed.commit,
              error: null,
            });
          } catch (error) {
            lastError = translate(error);
            const detail = failureText(lastError, secrets);
            recordPublish.run(
              randomUUID(),
              projectId,
              repo.principal ? null : repo.id,
              branch,
              null,
              input.message,
              'failed',
              detail,
            );
            results.push({
              repo: repo.id,
              path: repo.path,
              branch,
              status: 'failed',
              commit: null,
              error: detail,
            });
          }
        }
        const diff = await measure(projectId);
        // A single repo to publish: its failure is the answer, as before workspaces.
        if (targets.length === 1 && lastError !== undefined) {
          deps.onChanged?.(projectId, diff);
          throw lastError;
        }
        return { results, diff, several: measured.parts.length > 1 };
      });
      const pushed = outcome.results.filter((r) => r.status === 'pushed');
      deps.onChanged?.(projectId, outcome.diff);
      for (const r of pushed) {
        if (r.commit) deps.onPublished?.(projectId, r.commit, r.repo);
      }
      const { rebuildGraph } = deps;
      if (rebuildGraph && pushed.length > 0) {
        // Not awaited: the publish answers now; the graph is ready a bit later.
        // Behind whatever is queued (a turn sent meanwhile goes first), counted as ours so
        // the diff does not take it for a turn of Claude.
        own.set(projectId, (own.get(projectId) ?? 0) + 1);
        queue
          .enqueue(projectId, () => rebuildGraph(p.dir))
          .promise.catch((error: unknown) => deps.onError?.(error, 'graphify rebuild'))
          .finally(() => {
            const left = (own.get(projectId) ?? 1) - 1;
            if (left === 0) own.delete(projectId);
            else own.set(projectId, left);
          });
      }
      const main = pushed.find((r) => r.repo === MAIN_REPO_ID) ?? pushed[0] ?? outcome.results[0];
      return {
        commit: main?.commit ?? null,
        branch: main?.branch ?? '',
        diff: outcome.diff,
        ...(outcome.several ? { repos: outcome.results } : {}),
      };
    },

    sync: (projectId) => syncRepos(projectId, { mode: 'merge' }),

    git: gitOps,

    history(projectId, limit = 50) {
      const row = project.get(projectId);
      if (!row || row.status === 'archived') {
        throw new ChangesError('project_not_found', 'project not found');
      }
      // The first repo has no row in project_repos: its folder comes from the project.
      const firstFolder = store.get(projectId, MAIN_REPO_ID)?.path ?? '';
      const rows = publishes.all(projectId, Math.min(Math.max(limit, 1), 200));
      // Newest first: the first pushed publish of each repo is the newest one.
      const newest = new Map<string, string>();
      const pinnedRepos = new Set<string>();
      for (const p of rows) {
        const repo = p.repo_id ?? MAIN_REPO_ID;
        if (p.status === 'pushed' && p.commit_sha && !newest.has(repo)) newest.set(repo, p.id);
        if (p.pinned_sha !== null) pinnedRepos.add(repo);
      }
      return rows.map((p) => {
        const repo = p.repo_id ?? MAIN_REPO_ID;
        const pushed = p.status === 'pushed' && p.commit_sha !== null;
        const hasApp = !!store.get(projectId, repo)?.coolifyAppUuid;
        // The newest has nothing to roll back to, unless an older one is pinned: then it is
        // the way back.
        const canRollback =
          pushed && hasApp && (newest.get(repo) !== p.id || pinnedRepos.has(repo));
        return {
          id: p.id,
          branch: p.branch,
          commit: p.commit_sha,
          message: p.message,
          status: p.status,
          error: p.error,
          deployStatus: p.deploy_status,
          createdAt: p.created_at,
          repo,
          repoPath: p.repo_slug ?? firstFolder,
          ...(canRollback ? { canRollback: true } : {}),
          ...(pushed && p.pinned_sha === p.commit_sha ? { rolledBack: true } : {}),
        };
      });
    },

    async suggestMessage(projectId) {
      const p = mustReady(projectId);
      const { suggest } = deps;
      if (!suggest) throw new ChangesError('suggest_failed', 'no suggester');
      // Git in the slot; the call to Claude outside it (it reads nothing from the folder).
      const context = await exclusive(projectId, async () => {
        const measured = await measureAll(projectId);
        let text = '';
        for (const { repo, dir, summary } of measured.parts) {
          if (summary.files.length === 0 && measured.parts.length > 1) continue;
          const recent = await (
            await openProjectGit(dir)
          )
            .run(['log', '-5', '--format=%s', summary.base])
            .catch(() => '');
          if (measured.parts.length > 1) {
            text += `## Repo ${repo.path === '' ? '(project folder)' : `${repo.path}/`}\n`;
          }
          text += `Recent commits:\n${recent.trim() || '(none)'}\n\nChanged files:\n`;
          text += summary.files
            .map(
              (f) =>
                `${f.status} ${inProject(repo, f.path)} (+${f.additions ?? '?'} -${f.deletions ?? '?'})`,
            )
            .join('\n');
          text += '\n\n';
        }
        text += 'Diff:\n';
        for (const { dir, summary } of measured.parts) {
          for (const change of summary.files) {
            if (Buffer.byteLength(text) >= SUGGEST_CONTEXT_BYTES) break;
            const patch = await fileDiff(dir, summary.base, change, 8 * 1024);
            text += patch.binary ? `(binary file ${change.path})\n` : patch.patch;
          }
        }
        return text.slice(0, SUGGEST_CONTEXT_BYTES);
      });
      try {
        return await suggest(p.dir, context);
      } catch {
        throw new ChangesError('suggest_failed', 'claude did not answer');
      }
    },
  };
}
