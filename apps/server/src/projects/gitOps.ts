import {
  MAIN_REPO_ID,
  type DiffSummary,
  type GitOperation,
  type GitResult,
  type GitStatus,
  type Provider,
  type RepoSyncResult,
  type SyncResult,
} from '@devpod/shared';
import {
  checkoutBranch,
  currentBranch,
  deleteBranch,
  fetchBranches,
  gitStatus,
  GitOpError,
  inProgress,
  isDirty,
  pushBranch,
  rebaseOnto,
  resolveBranch,
  stashChanges,
  undoLastCommit,
  type GitOpErrorCode,
} from '../git/branches.js';
import { openProjectGit } from '../git/project.js';
import { containsCommit } from '../git/sync.js';
import type { RepoStore, WorkspaceRepo } from './repos.js';

/** HTTP status and Spanish text of each failure of the git menu. */
export const GITOP_TEXT: Record<GitOpErrorCode, [number, string]> = {
  repo_not_found: [404, 'Ese repo no está en el proyecto.'],
  repo_not_ready: [409, 'Ese repo todavía no está listo.'],
  invalid_branch: [400, 'Ese no es un nombre de rama válido.'],
  branch_not_found: [404, 'Esa rama no existe en este repo.'],
  branch_exists: [409, 'Ya existe una rama con ese nombre.'],
  branch_is_current: [409, 'No se puede borrar la rama en la que estás. Cambia de rama primero.'],
  not_merged: [
    409,
    'Esa rama tiene commits que no están en ninguna otra. Si igual quieres borrarla, confírmalo.',
  ],
  dirty_tree: [
    409,
    'Hay cambios sin commit. Publícalos, descártalos o guárdalos aparte antes de seguir.',
  ],
  operation_in_progress: [
    409,
    'Hay un rebase o un merge a medias. Termínalo (la IA puede hacerlo desde el chat) antes de seguir.',
  ],
  detached_head: [409, 'La carpeta no está en ninguna rama. Cambia a una rama primero.'],
  checkout_failed: [409, 'Git no pudo hacerlo.'],
  rebase_failed: [409, 'Git no pudo rebasar. No se cambió nada.'],
  push_diverged: [
    409,
    'La rama en GitHub tiene commits que no están aquí. Tráelos (con merge o rebase) y vuelve a subir, o sube forzado si sabes lo que haces.',
  ],
  push_stale: [
    409,
    'La rama en GitHub cambió desde la última vez que se leyó aquí, así que no se forzó. Usa «Actualizar ramas» y revisa antes de forzar.',
  ],
  push_rejected: [
    422,
    'GitHub rechazó el push (¿rama protegida o token sin permiso de escritura?).',
  ],
  push_failed: [502, 'No se pudo subir a GitHub. Puedes reintentar.'],
  fetch_rejected: [422, 'GitHub no dejó leer el repo (¿token sin acceso?). No se cambió nada.'],
  fetch_failed: [502, 'No se pudo leer GitHub. No se cambió nada; puedes reintentar.'],
  nothing_to_stash: [409, 'No hay cambios que guardar aparte.'],
  no_stash: [409, 'No hay cambios guardados aparte.'],
  stash_conflict: [
    409,
    'Los cambios guardados chocan con esta rama. Siguen guardados: cambia a la rama donde los guardaste.',
  ],
  nothing_to_undo: [409, 'No hay un commit anterior al que volver.'],
  already_pushed: [409, 'Ese commit ya se subió a GitHub: deshacerlo dejaría la rama distinta.'],
};

/** Why a git operation failed, in Spanish, for the lines of a result. */
export const gitOpText = (error: GitOpError): string => GITOP_TEXT[error.code][1];

/** What the git menu needs from the service of changes (they share its queue and its cache). */
export interface GitOpsContext {
  store: RepoStore;
  author: { name: string; email: string } | undefined;
  mustReady(projectId: string): { resolve(relativePath: string): Promise<string> };
  exclusive<T>(projectId: string, work: () => Promise<T>): Promise<T>;
  measure(projectId: string): Promise<DiffSummary>;
  token(projectId: string, repoId: string): string;
  syncRepos(
    projectId: string,
    options: {
      repo?: string | undefined;
      branch?: string | undefined;
      mode: 'merge' | 'rebase';
      provider?: Provider | undefined;
    },
  ): Promise<SyncResult>;
  startTurn:
    | ((
        projectId: string,
        title: string,
        prompt: string,
        afterTurn: () => Promise<void>,
        provider?: Provider,
      ) => string)
    | undefined;
  /** A push reached the repo's preview branch: history and deploy follow, as with Publish. */
  pushedPreview(projectId: string, repo: WorkspaceRepo, commit: string): void;
  onChanged(projectId: string, diff: DiffSummary): void;
}

export interface GitOps {
  /** The repo as the menu shows it (the principal when `repo` is absent). */
  status(projectId: string, repo?: string): Promise<GitStatus>;
  run(projectId: string, operation: GitOperation): Promise<GitResult>;
}

const commits = (n: number) => (n === 1 ? '1 commit' : `${n} commits`);
const where = (repo: { path: string }) => (repo.path === '' ? 'el proyecto' : `${repo.path}/`);

/** One line per repo of what a pull did. */
export function pullLines(repos: readonly RepoSyncResult[], mode: 'merge' | 'rebase'): string[] {
  const several = repos.length > 1;
  return repos.map((r) => {
    const text = ((): string => {
      switch (r.status) {
        case 'up_to_date':
          return 'Ya tienes todo lo de GitHub.';
        case 'fast_forwarded':
          return `Se trajeron ${commits(r.behind)} de GitHub.`;
        case 'rebased':
          return `Tus commits quedaron encima de ${commits(r.behind)} nuevos de GitHub.`;
        case 'no_remote_branch':
          return `La rama ${r.branch} todavía no existe en GitHub.`;
        case 'needs_merge':
          return mode === 'rebase'
            ? `El rebase sobre ${r.branch} encontró conflictos: la IA los resuelve en el chat.`
            : `GitHub tiene ${commits(r.behind)} que no están aquí y aquí hay trabajo sin publicar: la IA los integra en el chat.`;
        case 'failed':
          return r.error ?? 'No se pudo leer GitHub.';
      }
    })();
    return several ? `${where(r)}: ${text}` : text;
  });
}

/** The message that asks the AI to finish a rebase that stopped on conflicts. */
export function rebasePrompt(
  rebases: readonly { path: string; branch: string; onto: string }[],
): string {
  const lines = rebases.map((r) => {
    const place =
      r.path === '' ? 'En la carpeta del proyecto' : `En el repo de la carpeta \`${r.path}/\``;
    return `- ${place}: rebase de \`${r.branch}\` sobre \`${r.onto}\`, detenido por conflictos.`;
  });
  return [
    'Pedí un rebase y se detuvo por conflictos: quedó a medias, en curso.',
    '',
    ...lines,
    '',
    'Para cada uno:',
    '1. Mira `git status`: los archivos en conflicto están marcados.',
    '2. Resuélvelos entendiendo qué buscaba cada lado (conserva los dos cuando se pueda), quita todos los marcadores de conflicto y haz `git add` de cada archivo.',
    '3. Sigue con `GIT_EDITOR=true git rebase --continue`. Puede detenerse otra vez en el siguiente commit: repite hasta que termine.',
    '4. Si no se puede resolver sin una decisión mía, haz `git rebase --abort` y explícame por qué.',
    '5. Corre los tests o el build del proyecto si los tiene.',
    '',
    'No hagas push ni uses `git pull` o `git fetch`: GitHub no es accesible desde aquí. Al final resume qué conflictos hubo y cómo los resolviste.',
  ].join('\n');
}

export function createGitOps(ctx: GitOpsContext): GitOps {
  const { store } = ctx;

  /** The repo of the request and its folder; a repo still cloning has nothing to work on. */
  async function target(projectId: string, repoId: string | undefined) {
    const p = ctx.mustReady(projectId);
    const repo = store.get(projectId, repoId ?? MAIN_REPO_ID);
    if (!repo) throw new GitOpError('repo_not_found', 'no such repo in the project');
    if (!repo.principal && repo.status !== 'ready') {
      throw new GitOpError('repo_not_ready', 'the repo is not ready');
    }
    return { repo, dir: await p.resolve(repo.path) };
  }

  const tokenOf = (projectId: string, repo: WorkspaceRepo): string => {
    try {
      return ctx.token(projectId, repo.id);
    } catch {
      throw new GitOpError('push_failed', 'the repo has no token');
    }
  };

  async function finish(
    projectId: string,
    lines: string[],
    extra: Partial<Pick<GitResult, 'repos' | 'sessionId' | 'failed'>> = {},
  ): Promise<GitResult> {
    const diff = await ctx.measure(projectId);
    ctx.onChanged(projectId, diff);
    return { lines, failed: false, sessionId: null, ...extra, diff };
  }

  return {
    async status(projectId, repoId) {
      return ctx.exclusive(projectId, async () => {
        const { repo, dir } = await target(projectId, repoId);
        return gitStatus(dir, {
          repo: repo.id,
          path: repo.path,
          previewBranch: repo.previewBranch,
          base: repo.baseCommit,
        });
      });
    },

    async run(projectId, operation) {
      if (operation.op === 'pull') {
        // Network and merge or rebase: shared with "Traer", per repo, in its own slot.
        const result = await ctx.syncRepos(projectId, {
          repo: operation.repo,
          branch: operation.branch,
          mode: operation.mode,
          provider: operation.provider,
        });
        return {
          lines: pullLines(result.repos, operation.mode),
          failed: result.repos.some((r) => r.status === 'failed'),
          repos: result.repos,
          sessionId: result.sessionId,
          diff: result.diff,
        };
      }

      let sessionId: string | null = null;
      const lines = await ctx.exclusive(projectId, async (): Promise<string[]> => {
        const { repo, dir } = await target(projectId, operation.repo);
        switch (operation.op) {
          case 'fetch': {
            const { branches } = await fetchBranches({
              dir,
              remoteUrl: repo.repoUrl,
              token: tokenOf(projectId, repo),
            });
            return [
              branches === 1
                ? 'Se leyó 1 rama de GitHub.'
                : `Se leyeron ${branches} ramas de GitHub.`,
            ];
          }
          case 'checkout': {
            const done = await checkoutBranch(dir, operation);
            if (done.tracked) {
              return [`Se creó la rama «${done.branch}» desde la de GitHub y ahora estás en ella.`];
            }
            return [
              done.created
                ? `Se creó la rama «${done.branch}» y ahora estás en ella.`
                : `Ahora estás en la rama «${done.branch}».`,
            ];
          }
          case 'deleteBranch':
            await deleteBranch(dir, operation);
            return [`Se borró la rama «${operation.branch}» de esta carpeta (en GitHub sigue).`];
          case 'push': {
            const project = await openProjectGit(dir);
            const branch = operation.branch ?? (await currentBranch(project));
            if (branch === null) throw new GitOpError('detached_head', 'HEAD is not on a branch');
            const pushed = await pushBranch({
              dir,
              remoteUrl: repo.repoUrl,
              branch,
              token: tokenOf(projectId, repo),
              force: operation.force === true,
            });
            const out = [
              pushed.created
                ? `Se creó «${branch}» en GitHub con tu rama.`
                : pushed.forced
                  ? `Se subió «${branch}» a GitHub, forzado: se reemplazó lo que había.`
                  : `Se subió «${branch}» a GitHub.`,
            ];
            if (branch === repo.previewBranch) {
              // The preview branch moved: the diff starts there, and the deploy follows.
              store.setBase(projectId, repo.id, pushed.commit);
              ctx.pushedPreview(projectId, repo, pushed.commit);
              out.push('Esa es la rama de preview: se despliega.');
            }
            if (await isDirty(dir)) {
              out.push('Los cambios sin commit no se suben: usa Publicar para commit y push.');
            }
            return out;
          }
          case 'rebase': {
            const { author } = ctx;
            if (!author) throw new GitOpError('rebase_failed', 'no author configured');
            const project = await openProjectGit(dir);
            const onto = await resolveBranch(project, operation.onto);
            const branch = await currentBranch(project);
            if (branch === null) throw new GitOpError('detached_head', 'HEAD is not on a branch');
            if (await containsCommit(dir, onto.commit)) {
              return [`«${branch}» ya está encima de «${operation.onto}».`];
            }
            // The preview branch of GitHub: once the rebase is in, the diff starts there.
            const preview = onto.remote && onto.short === repo.previewBranch;
            const outcome = await rebaseOnto(dir, onto.commit, author);
            if (outcome === 'done') {
              if (preview) store.setBase(projectId, repo.id, onto.commit);
              return [`«${branch}» quedó encima de «${operation.onto}».`];
            }
            if (!ctx.startTurn) {
              return ['El rebase se detuvo por conflictos y no hay chat para resolverlos.'];
            }
            sessionId = ctx.startTurn(
              projectId,
              'Rebase con conflictos',
              rebasePrompt([{ path: repo.path, branch, onto: operation.onto }]),
              async () => {
                if (
                  preview &&
                  (await inProgress(dir)) === 'clean' &&
                  (await containsCommit(dir, onto.commit))
                ) {
                  store.setBase(projectId, repo.id, onto.commit);
                }
              },
              operation.provider,
            );
            return [`El rebase encontró conflictos: la IA los resuelve en el chat.`];
          }
          case 'stash': {
            const { author } = ctx;
            if (!author) throw new GitOpError('nothing_to_stash', 'no author configured');
            await stashChanges(dir, operation.action, author);
            return [
              operation.action === 'push'
                ? 'Los cambios quedaron guardados aparte. La carpeta está limpia.'
                : 'Volvieron los cambios guardados aparte.',
            ];
          }
          case 'undoCommit':
            await undoLastCommit(dir, repo.baseCommit);
            return ['El último commit se deshizo: sus cambios quedaron como pendientes.'];
        }
      });
      return finish(projectId, lines, { sessionId });
    },
  };
}
