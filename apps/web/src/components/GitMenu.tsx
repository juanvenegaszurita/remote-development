import { useEffect, useRef, useState } from 'react';
import {
  MAIN_REPO_ID,
  type GitOperation,
  type ProjectDto,
  type ProviderStatus,
} from '@devpod/shared';
import { ApiError } from '../api.js';
import { runGit, useGitStatus } from '../hooks/useGit.js';
import { openSession } from '../projectEvents.js';
import {
  CreateDialog,
  DeleteDialog,
  PullDialog,
  PushDialog,
  RebaseDialog,
  SwitchDialog,
  UndoDialog,
} from './GitDialogs.js';
import { Icon, type IconName } from './Icon.js';
import { repoName } from './PublishButton.js';

type DialogKind = 'switch' | 'create' | 'delete' | 'pull' | 'push' | 'rebase' | 'undo';

export interface GitNotice {
  tone: 'ok' | 'error';
  lines: string[];
}

function Heading({ children }: { children: string }) {
  return (
    <p
      role="presentation"
      className="px-3 pt-2.5 pb-1 text-[0.6875rem] font-medium tracking-wide text-zinc-500 uppercase"
    >
      {children}
    </p>
  );
}

function Item(props: {
  icon: IconName;
  label: string;
  hint?: string | undefined;
  disabled?: boolean | undefined;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={props.disabled}
      onClick={props.onClick}
      className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm text-zinc-200 hover:bg-zinc-800 disabled:opacity-40 disabled:hover:bg-transparent"
    >
      <Icon name={props.icon} className="size-4 shrink-0 text-zinc-400" />
      <span className="min-w-0">
        <span className="block truncate">{props.label}</span>
        {props.hint && <span className="block truncate text-xs text-zinc-500">{props.hint}</span>}
      </span>
    </button>
  );
}

/**
 * The git commands of a project in one menu (F42): branches, pull, push, rebase, and a few
 * more. Anyone with the project can use them. With several repos, the menu works on one at a
 * time (the one chosen at the top). The server does the work; here each command asks only what
 * it needs.
 */
export function GitMenu({
  project,
  providers,
  onOpenChat,
  onResult,
}: {
  project: ProjectDto;
  providers?: ProviderStatus[] | undefined;
  /** Phone: show the chat where the AI solves a conflict. */
  onOpenChat?: (() => void) | undefined;
  onResult: (notice: GitNotice | null) => void;
}) {
  const repos = project.repos.length > 0 ? project.repos : null;
  const [repoId, setRepoId] = useState(repos?.[0]?.id ?? MAIN_REPO_ID);
  const { state, reload } = useGitStatus(project.id, repoId);
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<DialogKind | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  async function run(operation: GitOperation, from: 'menu' | 'dialog') {
    setBusy(true);
    setDialogError(null);
    onResult(null);
    try {
      const result = await runGit(project.id, operation);
      onResult({ tone: result.failed ? 'error' : 'ok', lines: result.lines });
      if (result.sessionId !== null) {
        openSession(project.id, result.sessionId);
        onOpenChat?.();
      }
      setDialog(null);
      reload();
    } catch (error) {
      const message = error instanceof ApiError ? error.message : 'No se pudo hacer.';
      if (from === 'dialog') setDialogError(message);
      else onResult({ tone: 'error', lines: [message] });
    } finally {
      setBusy(false);
    }
  }

  const git = state.status === 'ready' ? state.git : null;
  const pick = (kind: DialogKind) => {
    setOpen(false);
    setDialogError(null);
    setDialog(kind);
    // The menu may have been opened a while ago: read the branches again.
    reload();
  };
  const quick = (operation: GitOperation) => {
    setOpen(false);
    void run(operation, 'menu');
  };

  const shared = {
    busy,
    error: dialogError,
    onRun: (operation: GitOperation) => void run(operation, 'dialog'),
    onCancel: () => setDialog(null),
  };
  const dialogs =
    git &&
    dialog &&
    (dialog === 'switch' ? (
      <SwitchDialog git={git} {...shared} />
    ) : dialog === 'create' ? (
      <CreateDialog git={git} {...shared} />
    ) : dialog === 'delete' ? (
      <DeleteDialog git={git} {...shared} />
    ) : dialog === 'pull' ? (
      <PullDialog git={git} project={project} providers={providers} {...shared} />
    ) : dialog === 'push' ? (
      <PushDialog git={git} {...shared} />
    ) : dialog === 'rebase' ? (
      <RebaseDialog git={git} providers={providers} {...shared} />
    ) : (
      <UndoDialog git={git} {...shared} />
    ));

  const label = git ? (git.branch ?? `(${git.head})`) : 'Git';
  const halfDone =
    git?.state === 'rebasing'
      ? 'Hay un rebase a medias: la IA tiene que terminarlo en el chat.'
      : git?.state === 'merging'
        ? 'Hay un merge a medias: la IA tiene que terminarlo en el chat.'
        : null;

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-label="Menú de git"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setOpen((value) => !value);
          if (!open) reload();
        }}
        className="flex h-9 max-w-40 items-center gap-1.5 rounded-lg px-2.5 text-sm text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
      >
        <Icon name="branch" className="size-4 shrink-0" />
        <span className="truncate">{label}</span>
        <Icon name="chevron" className="size-3.5 shrink-0" />
      </button>

      {open && (
        <div
          role="menu"
          aria-label="Comandos de git"
          className="absolute top-full right-0 z-30 mt-1 max-h-[70dvh] w-72 overflow-y-auto rounded-xl bg-zinc-900 py-1 shadow-xl ring-1 ring-zinc-700"
        >
          {repos && repos.length > 1 && (
            <div className="border-b border-zinc-800 px-3 py-2">
              <label className="block text-xs text-zinc-400">
                Repo
                <select
                  value={repoId}
                  onChange={(event) => setRepoId(event.target.value)}
                  className="mt-1 w-full rounded-lg bg-zinc-950 px-2 py-1.5 text-sm text-zinc-100 ring-1 ring-zinc-700"
                >
                  {repos
                    .filter((repo) => repo.principal || repo.status === 'ready')
                    .map((repo) => (
                      <option key={repo.id} value={repo.id}>
                        {repoName(repo.path)}
                      </option>
                    ))}
                </select>
              </label>
            </div>
          )}

          {state.status === 'error' && (
            <p role="alert" className="px-3 py-2 text-xs text-amber-200">
              {state.message}
            </p>
          )}
          {git && (
            <div className="border-b border-zinc-800 px-3 py-2 text-xs text-zinc-400">
              <p className="truncate">
                En <span className="font-mono text-zinc-200">{git.branch ?? `(${git.head})`}</span>
                {git.dirty ? ' · con cambios sin commit' : ''}
                {git.stashes > 0 ? ` · ${git.stashes} guardado aparte` : ''}
              </p>
              {halfDone && <p className="mt-1 text-amber-200">{halfDone}</p>}
            </div>
          )}

          <Heading>Rama</Heading>
          <Item
            icon="branch"
            label="Cambiar de rama…"
            disabled={!git}
            onClick={() => pick('switch')}
          />
          <Item icon="plus" label="Nueva rama…" disabled={!git} onClick={() => pick('create')} />
          <Item
            icon="trash"
            label="Borrar una rama…"
            disabled={!git}
            onClick={() => pick('delete')}
          />

          <Heading>Sincronizar con GitHub</Heading>
          <Item
            icon="refresh"
            label="Actualizar ramas"
            hint="Lee las ramas de GitHub sin tocar tu carpeta"
            disabled={!git}
            onClick={() => quick({ op: 'fetch', repo: repoId })}
          />
          <Item
            icon="download"
            label="Traer de GitHub (pull)…"
            hint="Con merge o con rebase"
            disabled={!git}
            onClick={() => pick('pull')}
          />
          <Item
            icon="upload"
            label="Subir a GitHub (push)…"
            hint="Normal o forzado"
            disabled={!git}
            onClick={() => pick('push')}
          />

          <Heading>Historia</Heading>
          <Item
            icon="flow"
            label="Rebase sobre otra rama…"
            disabled={!git}
            onClick={() => pick('rebase')}
          />
          <Item
            icon="archive"
            label="Guardar cambios aparte"
            hint="Deja la carpeta limpia"
            disabled={!git?.dirty}
            onClick={() => quick({ op: 'stash', repo: repoId, action: 'push' })}
          />
          <Item
            icon="undo"
            label={`Recuperar lo guardado aparte${git && git.stashes > 0 ? ` (${git.stashes})` : ''}`}
            disabled={!git || git.stashes === 0}
            onClick={() => quick({ op: 'stash', repo: repoId, action: 'pop' })}
          />
          <Item
            icon="undo"
            label="Deshacer el último commit…"
            hint="Sus cambios quedan pendientes"
            disabled={!git?.canUndoCommit}
            onClick={() => pick('undo')}
          />
        </div>
      )}
      {dialogs}
    </div>
  );
}
