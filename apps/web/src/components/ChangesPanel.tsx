import { useState, type ReactNode } from 'react';
import {
  MAIN_REPO_ID,
  type DiffSummary,
  type FileChange,
  type ProjectDto,
  type ProviderStatus,
  type RepoDiff,
} from '@devpod/shared';
import { ApiError } from '../api.js';
import { useDiff, useFileDiff } from '../hooks/useDiff.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { DiffViewer } from './DiffViewer.js';
import { EmptyState } from './EmptyState.js';
import { GitMenu } from './GitMenu.js';
import { Icon } from './Icon.js';
import { repoName } from './PublishButton.js';

const statusLabel: Record<FileChange['status'], [string, string]> = {
  added: ['A', 'text-emerald-400'],
  modified: ['M', 'text-amber-300'],
  deleted: ['D', 'text-red-400'],
  renamed: ['R', 'text-sky-300'],
  typechange: ['T', 'text-zinc-400'],
};
const statusName: Record<FileChange['status'], string> = {
  added: 'nuevo',
  modified: 'modificado',
  deleted: 'borrado',
  renamed: 'renombrado',
  typechange: 'cambió de tipo',
};

/** Open files reload their patch when the changes do. */
const versionOf = (diff: DiffSummary) => diff.version;

/** Files changed since the last publish; side by side on desktop, unified on the phone. */
export function ChangesPanel({
  project,
  layout,
  onOpenChat,
  providers,
}: {
  project: ProjectDto;
  layout: 'split' | 'unified';
  /** Phone: show the chat where the AI solves what came from GitHub. */
  onOpenChat?: (() => void) | undefined;
  /** The providers of the pod: who can solve the conflicts of a pull or a rebase. */
  providers?: ProviderStatus[] | undefined;
}) {
  if (project.status !== 'ready') {
    return (
      <Frame>
        <EmptyState icon="diff" title="Sin cambios">
          El proyecto todavía no está listo.
        </EmptyState>
      </Frame>
    );
  }
  return (
    <Changes project={project} layout={layout} onOpenChat={onOpenChat} providers={providers} />
  );
}

interface Notice {
  tone: 'ok' | 'error';
  lines: string[];
}

function Frame({
  children,
  header,
  notice,
}: {
  children: ReactNode;
  header?: ReactNode;
  notice?: Notice | null;
}) {
  return (
    <section aria-label="Cambios" className="flex h-full min-h-0 flex-col">
      <header className="flex min-h-12 flex-wrap items-center gap-2 border-b border-zinc-800 px-4 py-2">
        <h2 className="text-sm font-medium">Cambios</h2>
        {header}
      </header>
      {notice && (
        <div
          role={notice.tone === 'error' ? 'alert' : 'status'}
          className={`border-b border-zinc-800 px-4 py-2 text-xs ${notice.tone === 'error' ? 'text-red-300' : 'text-zinc-300'}`}
        >
          {notice.lines.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
    </section>
  );
}

function Changes({
  project,
  layout,
  onOpenChat,
  providers,
}: {
  project: ProjectDto;
  layout: 'split' | 'unified';
  onOpenChat?: (() => void) | undefined;
  providers?: ProviderStatus[] | undefined;
}) {
  const { state, reload, discard } = useDiff(project.id);
  const [notice, setNotice] = useState<Notice | null>(null);
  const diff = state.status === 'ready' ? state.diff : null;
  /** What Discard would drop: every repo, or only `repo`. */
  const [confirming, setConfirming] = useState<{ diff: DiffSummary; repo?: RepoDiff } | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const [discardError, setDiscardError] = useState<string | null>(null);

  async function confirmDiscard(reviewed: { diff: DiffSummary; repo?: RepoDiff }) {
    setDiscarding(true);
    setDiscardError(null);
    try {
      if (reviewed.repo) await discard(reviewed.repo.version, reviewed.repo.repo);
      else await discard(reviewed.diff.version);
      setConfirming(null);
    } catch (error) {
      setDiscardError(error instanceof ApiError ? error.message : 'No se pudo descartar.');
      // The changes moved: show the current ones.
      if (error instanceof ApiError && error.code === 'changed_since_review') reload();
    } finally {
      setDiscarding(false);
    }
  }

  const confirmingCount = confirming ? (confirming.repo?.files ?? confirming.diff.files.length) : 0;
  const dialog = confirming && (
    <ConfirmDialog
      title={
        confirming.repo
          ? `¿Descartar los cambios de ${repoName(confirming.repo.path)}?`
          : '¿Descartar los cambios?'
      }
      confirmLabel="Descartar"
      busyLabel="Descartando…"
      busy={discarding}
      error={discardError}
      onConfirm={() => void confirmDiscard(confirming)}
      onCancel={() => {
        setConfirming(null);
        setDiscardError(null);
      }}
    >
      Se deshacen los cambios de{' '}
      {confirmingCount === 1 ? '1 archivo' : `${confirmingCount} archivos`} y los commits de Claude
      desde la última publicación:{' '}
      {confirming.repo
        ? 'la carpeta de ese repo vuelve a su último estado publicado; los otros repos no cambian.'
        : confirming.diff.repos
          ? 'cada repo vuelve a su último estado publicado.'
          : 'la carpeta vuelve al último estado publicado.'}{' '}
      No se puede deshacer.
    </ConfirmDialog>
  );

  const header = (
    <>
      {diff && diff.files.length > 0 && (
        <span className="text-xs text-zinc-500 tabular-nums">
          {diff.files.length} {diff.files.length === 1 ? 'archivo' : 'archivos'} ·{' '}
          <span className="text-emerald-400">+{diff.additions}</span>{' '}
          <span className="text-red-400">−{diff.deletions}</span>
        </span>
      )}
      <span className="ml-auto" />
      <GitMenu
        project={project}
        providers={providers}
        onOpenChat={onOpenChat}
        onResult={setNotice}
      />
      {diff && diff.files.length > 0 && (
        <button
          type="button"
          onClick={() => setConfirming({ diff })}
          className="flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-sm text-zinc-400 hover:bg-zinc-900 hover:text-red-300"
        >
          <Icon name="undo" className="size-4" />
          Descartar
        </button>
      )}
      <button
        type="button"
        onClick={reload}
        aria-label="Actualizar cambios"
        title="Actualizar"
        className={`grid size-9 place-items-center rounded-lg text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100`}
      >
        <Icon name="refresh" className="size-4" />
      </button>
    </>
  );

  if (state.status === 'loading') {
    return (
      <Frame header={header} notice={notice}>
        <div className="h-full" aria-busy="true" />
      </Frame>
    );
  }
  if (state.status === 'error') {
    return (
      <Frame header={header} notice={notice}>
        <EmptyState icon="diff" title="No se pudieron leer los cambios">
          {state.message}
        </EmptyState>
      </Frame>
    );
  }
  const { diff: summary } = state;
  if (summary.files.length === 0) {
    return (
      <Frame header={header} notice={notice}>
        <EmptyState icon="diff" title="Sin cambios">
          Aquí verás los archivos que Claude modifique desde la última publicación.
        </EmptyState>
      </Frame>
    );
  }
  const version = versionOf(summary);
  // A few files open by themselves; with many, the list comes first.
  const openAll = summary.files.length <= 3;
  const list = (files: FileChange[]) => (
    <ul className="divide-y divide-zinc-800">
      {files.map((file) => (
        <li key={file.path}>
          <FileItem
            projectId={project.id}
            file={file}
            version={version}
            layout={layout}
            open={openAll}
          />
        </li>
      ))}
    </ul>
  );
  // Several repos: the files of each one under its folder, each with its own Discard.
  const groups = (summary.repos ?? []).filter((repo) => repo.files > 0);
  return (
    <Frame header={header} notice={notice}>
      {dialog}
      {summary.repos
        ? groups.map((repo) => (
            <section key={repo.repo} aria-label={`Repo ${repoName(repo.path)}`}>
              <h3 className="flex items-center gap-2 border-y border-zinc-800 bg-zinc-900/60 px-4 py-1.5 text-xs">
                <Icon name="folder" className="size-3.5 text-zinc-500" />
                <span className="min-w-0 truncate font-mono text-zinc-300">
                  {repoName(repo.path)}
                </span>
                <span className="shrink-0 text-zinc-500 tabular-nums">
                  {repo.files} · <span className="text-emerald-400">+{repo.additions}</span>{' '}
                  <span className="text-red-400">−{repo.deletions}</span>
                </span>
                <button
                  type="button"
                  onClick={() => setConfirming({ diff: summary, repo })}
                  aria-label={`Descartar los cambios de ${repoName(repo.path)}`}
                  className="ml-auto flex h-8 items-center gap-1 rounded-lg px-2 text-zinc-400 hover:bg-zinc-800 hover:text-red-300"
                >
                  <Icon name="undo" className="size-3.5" />
                  Descartar
                </button>
              </h3>
              {list(summary.files.filter((file) => (file.repo ?? MAIN_REPO_ID) === repo.repo))}
            </section>
          ))
        : list(summary.files)}
    </Frame>
  );
}

function FileItem(props: {
  projectId: string;
  file: FileChange;
  version: string;
  layout: 'split' | 'unified';
  open: boolean;
}) {
  const { file } = props;
  const [letter, color] = statusLabel[file.status];
  // The patch is fetched only while the file is open.
  const [open, setOpen] = useState(props.open);
  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)} className="group">
      <summary className="sticky top-0 z-10 flex cursor-pointer list-none items-center gap-2 bg-zinc-950/95 px-4 py-2.5 text-sm backdrop-blur select-none">
        <span
          className={`w-3 shrink-0 font-mono text-xs font-semibold ${color}`}
          title={statusName[file.status]}
        >
          {letter}
        </span>
        <span className="sr-only">{statusName[file.status]}:</span>
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-zinc-200" title={file.path}>
          {file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
        </span>
        <span className="shrink-0 font-mono text-xs tabular-nums">
          {file.binary ? (
            <span className="text-zinc-500">binario</span>
          ) : (
            <>
              <span className="text-emerald-400">+{file.additions ?? '?'}</span>{' '}
              <span className="text-red-400">−{file.deletions ?? '?'}</span>
            </>
          )}
        </span>
      </summary>
      {open && <FilePatch {...props} />}
    </details>
  );
}

function FilePatch(props: {
  projectId: string;
  file: FileChange;
  version: string;
  layout: 'split' | 'unified';
}) {
  if (props.file.binary) {
    return (
      <p className="px-4 pb-3 text-xs text-zinc-500">
        Archivo binario: no se muestra su contenido.
      </p>
    );
  }
  return <LoadedPatch {...props} />;
}

function LoadedPatch(props: {
  projectId: string;
  file: FileChange;
  version: string;
  layout: 'split' | 'unified';
}) {
  const state = useFileDiff(props.projectId, props.file.path, props.version);
  if (state.status === 'loading') return <div className="h-10" aria-busy="true" />;
  if (state.status === 'error') {
    return <p className="px-4 pb-3 text-xs text-red-300">{state.message}</p>;
  }
  return (
    <div className="border-t border-zinc-900 pb-2">
      <DiffViewer patch={state.file.patch} layout={props.layout} />
      {state.file.truncated && (
        <p className="px-4 pt-2 text-xs text-zinc-500">
          El diff de este archivo es muy grande: se muestran los primeros 512 KB.
        </p>
      )}
    </div>
  );
}
