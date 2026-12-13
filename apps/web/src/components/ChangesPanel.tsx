import { useState, type ReactNode } from 'react';
import type { DiffSummary, FileChange, ProjectDto } from '@devpod/shared';
import { useDiff, useFileDiff } from '../hooks/useDiff.js';
import { DiffViewer } from './DiffViewer.js';
import { EmptyState } from './EmptyState.js';
import { Icon } from './Icon.js';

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

/** A version of the summary: open files reload their patch when it changes. */
const versionOf = (diff: DiffSummary) =>
  `${diff.base}:${diff.files.map((f) => `${f.path}:${f.additions}:${f.deletions}`).join('|')}`;

/** Files changed since the last publish; side by side on desktop, unified on the phone. */
export function ChangesPanel({
  project,
  layout,
}: {
  project: ProjectDto;
  layout: 'split' | 'unified';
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
  return <Changes project={project} layout={layout} />;
}

function Frame({ children, header }: { children: ReactNode; header?: ReactNode }) {
  return (
    <section aria-label="Cambios" className="flex h-full min-h-0 flex-col">
      <header className="flex min-h-12 items-center gap-2 border-b border-zinc-800 px-4 py-2">
        <h2 className="text-sm font-medium">Cambios</h2>
        {header}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
    </section>
  );
}

function Changes({ project, layout }: { project: ProjectDto; layout: 'split' | 'unified' }) {
  const { state, reload } = useDiff(project.id);
  const diff = state.status === 'ready' ? state.diff : null;
  const header = (
    <>
      {diff && diff.files.length > 0 && (
        <span className="text-xs text-zinc-500 tabular-nums">
          {diff.files.length} {diff.files.length === 1 ? 'archivo' : 'archivos'} ·{' '}
          <span className="text-emerald-400">+{diff.additions}</span>{' '}
          <span className="text-red-400">−{diff.deletions}</span>
        </span>
      )}
      <button
        type="button"
        onClick={reload}
        aria-label="Actualizar cambios"
        title="Actualizar"
        className="ml-auto grid size-9 place-items-center rounded-lg text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
      >
        <Icon name="refresh" className="size-4" />
      </button>
    </>
  );

  if (state.status === 'loading') {
    return (
      <Frame header={header}>
        <div className="h-full" aria-busy="true" />
      </Frame>
    );
  }
  if (state.status === 'error') {
    return (
      <Frame header={header}>
        <EmptyState icon="diff" title="No se pudieron leer los cambios">
          {state.message}
        </EmptyState>
      </Frame>
    );
  }
  const { diff: summary } = state;
  if (summary.files.length === 0) {
    return (
      <Frame header={header}>
        <EmptyState icon="diff" title="Sin cambios">
          Aquí verás los archivos que Claude modifique desde la última publicación.
        </EmptyState>
      </Frame>
    );
  }
  const version = versionOf(summary);
  // A few files open by themselves; with many, the list comes first.
  const openAll = summary.files.length <= 3;
  return (
    <Frame header={header}>
      <ul className="divide-y divide-zinc-800">
        {summary.files.map((file) => (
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
