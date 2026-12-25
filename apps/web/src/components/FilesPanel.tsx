import { useEffect, useState } from 'react';
import type { FileEntry, ProjectDto } from '@devpod/shared';
import { dropDraftsUnder, hasDraftsUnder, resetDrafts } from '../files/drafts.js';
import {
  createEntry,
  deleteEntry,
  downloadUrl,
  renameEntry,
  useFolder,
} from '../hooks/useFiles.js';
import { onDiff } from '../projectEvents.js';
import type { Route } from '../route.js';
import { EmptyState } from './EmptyState.js';
import { DeleteDialog, EntryMenu, NameDialog, type FileDialog } from './FileActions.js';
import { FileView } from './FileView.js';
import { Icon } from './Icon.js';

/** Open folders and last file of each project: they stay when you change tabs. */
const openFolders = new Map<string, ReadonlySet<string>>();
const lastFile = new Map<string, string>();

/** The Archivos tab, with the file that was open in it. */
export function filesRoute(projectId: string): Route {
  const file = lastFile.get(projectId);
  return { name: 'project', projectId, tab: 'files', ...(file === undefined ? {} : { file }) };
}

/** Forgets what was open (tests start clean). */
export function resetFiles(): void {
  openFolders.clear();
  lastFile.clear();
  resetDrafts();
}

/** "a/b/c.ts" -> ["a", "a/b"] */
const parentsOf = (path: string): string[] =>
  path
    .split('/')
    .slice(0, -1)
    .map((_, i, parts) => parts.slice(0, i + 1).join('/'));

/** Explorer of the project's files (F14): the tree, and the open file, which can be edited (F26). */
export function FilesPanel({
  project,
  file,
  navigate,
}: {
  project: ProjectDto;
  /** Open file, from the URL: the phone's back button returns to the tree. */
  file: string | undefined;
  navigate: (route: Route) => void;
}) {
  if (project.status !== 'ready') {
    return (
      <EmptyState icon="folder" title="Sin archivos">
        El proyecto todavía no está listo.
      </EmptyState>
    );
  }
  return <Explorer projectId={project.id} file={file} navigate={navigate} />;
}

function Explorer({
  projectId,
  file,
  navigate,
}: {
  projectId: string;
  file: string | undefined;
  navigate: (route: Route) => void;
}) {
  const [version, setVersion] = useState(0);
  const [open, setOpen] = useState<ReadonlySet<string>>(
    () => new Set([...(openFolders.get(projectId) ?? []), ...(file ? parentsOf(file) : [])]),
  );

  const [dialog, setDialog] = useState<FileDialog | null>(null);

  useEffect(() => {
    openFolders.set(projectId, open);
  }, [projectId, open]);
  useEffect(() => {
    if (file === undefined) lastFile.delete(projectId);
    else lastFile.set(projectId, file);
  }, [projectId, file]);
  // Claude finished a turn, or something was published or discarded.
  useEffect(() => onDiff(projectId, () => setVersion((n) => n + 1)), [projectId]);

  const toggle = (path: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  const show = (path: string | undefined) =>
    navigate({
      name: 'project',
      projectId,
      tab: 'files',
      ...(path === undefined ? {} : { file: path }),
    });

  const refresh = () => setVersion((n) => n + 1);
  const underMoved = (path: string, from: string) => path === from || path.startsWith(`${from}/`);
  /** The folder where a new file goes by default: the one of the open file. */
  const folderOfOpenFile = file === undefined ? '' : file.split('/').slice(0, -1).join('/');

  const created = async (type: 'file' | 'dir', path: string) => {
    const made = await createEntry(projectId, path, type);
    setOpen(
      (current) => new Set([...current, ...parentsOf(made), ...(type === 'dir' ? [made] : [])]),
    );
    refresh();
    setDialog(null);
    if (type === 'file') show(made);
  };
  const renamed = async (from: string, to: string) => {
    const moved = await renameEntry(projectId, from, to);
    dropDraftsUnder(projectId, from);
    setOpen(
      (current) =>
        new Set(
          [...current].map((folder) =>
            underMoved(folder, from) ? moved + folder.slice(from.length) : folder,
          ),
        ),
    );
    refresh();
    setDialog(null);
    if (file !== undefined && underMoved(file, from)) show(moved + file.slice(from.length));
  };
  const deleted = async (path: string) => {
    await deleteEntry(projectId, path);
    dropDraftsUnder(projectId, path);
    setOpen((current) => new Set([...current].filter((folder) => !underMoved(folder, path))));
    refresh();
    setDialog(null);
    if (file !== undefined && underMoved(file, path)) show(undefined);
  };
  const prefix = (folder: string) => (folder === '' ? '' : `${folder}/`);

  return (
    // Side by side when the panel is wide enough; if not, the file covers the tree.
    <div className="@container h-full">
      <div className="flex h-full min-h-0">
        <section
          aria-label="Archivos"
          className={`min-h-0 w-full flex-col ${
            file === undefined ? 'flex' : 'hidden @2xl:flex'
          } @2xl:w-60 @2xl:shrink-0 @2xl:border-r @2xl:border-zinc-800`}
        >
          <header className="flex min-h-11 items-center justify-between border-b border-zinc-800 pr-1 pl-4">
            <h2 className="text-sm font-medium">Archivos</h2>
            <div className="flex">
              <button
                type="button"
                onClick={() =>
                  setDialog({ kind: 'create', type: 'file', folder: folderOfOpenFile })
                }
                aria-label="Nuevo archivo"
                title="Nuevo archivo"
                className="grid size-10 place-items-center rounded-lg text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
              >
                <Icon name="plus" className="size-4" />
              </button>
              <button
                type="button"
                onClick={() => setDialog({ kind: 'create', type: 'dir', folder: folderOfOpenFile })}
                aria-label="Nueva carpeta"
                title="Nueva carpeta"
                className="grid size-10 place-items-center rounded-lg text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
              >
                <Icon name="folder" className="size-4" />
              </button>
              <button
                type="button"
                onClick={() => setVersion((n) => n + 1)}
                aria-label="Actualizar archivos"
                title="Actualizar"
                className="grid size-10 place-items-center rounded-lg text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
              >
                <Icon name="refresh" className="size-4" />
              </button>
            </div>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto py-1">
            <Folder
              projectId={projectId}
              path=""
              depth={0}
              version={version}
              open={open}
              selected={file}
              onToggle={toggle}
              onSelect={show}
              onMenu={(path, type) => setDialog({ kind: 'menu', path, type })}
            />
          </div>
        </section>
        {file === undefined ? (
          <div className="hidden min-w-0 flex-1 @2xl:block">
            <EmptyState icon="file" title="Elige un archivo">
              Su contenido aparece aquí.
            </EmptyState>
          </div>
        ) : (
          <div className="min-w-0 flex-1">
            <FileView
              key={file}
              projectId={projectId}
              path={file}
              version={version}
              onClose={() => show(undefined)}
            />
          </div>
        )}
      </div>
      {dialog?.kind === 'menu' && (
        <EntryMenu
          path={dialog.path}
          type={dialog.type}
          onPick={setDialog}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'create' && (
        <NameDialog
          title={dialog.type === 'file' ? 'Nuevo archivo' : 'Nueva carpeta'}
          label="Ruta dentro del proyecto"
          hint="Si las carpetas no existen, se crean. El archivo nuevo queda vacío."
          initial={prefix(dialog.folder)}
          submit="Crear"
          onSubmit={(path) => created(dialog.type, path)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'rename' && (
        <NameDialog
          title={
            dialog.type === 'dir' ? 'Renombrar o mover la carpeta' : 'Renombrar o mover el archivo'
          }
          label="Nueva ruta"
          hint={
            <>
              Cambia el nombre, o la carpeta para moverlo. La carpeta de destino tiene que existir.
              {hasDraftsUnder(projectId, dialog.path) &&
                ' Tiene cambios sin guardar en el editor: se pierden.'}
            </>
          }
          initial={dialog.path}
          submit="Mover"
          onSubmit={(to) => renamed(dialog.path, to)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'delete' && (
        <DeleteDialog
          path={dialog.path}
          type={dialog.type}
          unsaved={hasDraftsUnder(projectId, dialog.path)}
          onDelete={() => deleted(dialog.path)}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}

interface TreeProps {
  projectId: string;
  path: string;
  depth: number;
  version: number;
  open: ReadonlySet<string>;
  selected: string | undefined;
  onToggle: (path: string) => void;
  onSelect: (path: string) => void;
  onMenu: (path: string, type: 'file' | 'dir') => void;
}

const indent = (depth: number) => ({ paddingLeft: `${0.75 + depth * 0.875}rem` });

/** The entries of one folder; it is read when it opens. */
function Folder(props: TreeProps) {
  const { path, depth } = props;
  const state = useFolder(props.projectId, path, props.version);
  const note = 'py-1.5 pr-3 text-xs text-zinc-500';
  if (state.status === 'loading') return <div className="h-8" aria-busy="true" />;
  if (state.status === 'error') {
    return (
      <p role="alert" className="py-1.5 pr-3 text-xs text-red-300" style={indent(depth)}>
        {state.message}
      </p>
    );
  }
  const { entries, truncated } = state.data;
  if (entries.length === 0) {
    return (
      <p className={note} style={indent(depth)}>
        Carpeta vacía
      </p>
    );
  }
  return (
    <ul>
      {entries.map((entry) => (
        <Entry
          key={entry.name}
          {...props}
          entry={entry}
          path={path === '' ? entry.name : `${path}/${entry.name}`}
        />
      ))}
      {truncated && (
        <li className={note} style={indent(depth)}>
          Hay más archivos: se muestran los primeros {entries.length}.
        </li>
      )}
    </ul>
  );
}

function Entry({ entry, ...props }: TreeProps & { entry: FileEntry }) {
  const { path, depth, selected } = props;
  const isOpen = entry.type === 'dir' && props.open.has(path);
  return (
    <li>
      <div className="flex items-center">
        <button
          type="button"
          disabled={entry.type === 'blocked'}
          onClick={() => (entry.type === 'dir' ? props.onToggle(path) : props.onSelect(path))}
          {...(entry.type === 'dir' ? { 'aria-expanded': isOpen } : {})}
          aria-current={selected === path ? 'true' : undefined}
          title={
            entry.type === 'blocked' ? 'Es un enlace fuera del proyecto o no se puede leer' : path
          }
          style={indent(depth)}
          className="flex min-h-10 min-w-0 flex-1 items-center gap-1.5 pr-3 text-left text-sm text-zinc-300 hover:bg-zinc-900 disabled:text-zinc-600 aria-[current=true]:bg-zinc-800 aria-[current=true]:text-zinc-100 lg:min-h-7 lg:text-[0.8125rem]"
        >
          {entry.type === 'dir' ? (
            <Icon
              name="chevron"
              className={`size-3.5 shrink-0 text-zinc-500 ${isOpen ? '' : '-rotate-90'}`}
            />
          ) : (
            <span className="w-3.5 shrink-0" />
          )}
          <Icon
            name={entry.type === 'dir' ? 'folder' : 'file'}
            className={`size-4 shrink-0 ${entry.type === 'dir' ? 'text-sky-400/80' : 'text-zinc-500'}`}
          />
          <span className="truncate">{entry.name}</span>
        </button>
        {entry.type !== 'blocked' && (
          <button
            type="button"
            onClick={() => props.onMenu(path, entry.type === 'dir' ? 'dir' : 'file')}
            aria-label={`Más acciones de ${entry.name}`}
            title="Más acciones"
            className="grid size-9 shrink-0 place-items-center rounded-lg text-zinc-500 hover:bg-zinc-800 hover:text-zinc-100 lg:size-7"
          >
            <Icon name="more" className="size-4" />
          </button>
        )}
        {/* Only a file: a folder is not downloaded (yet). */}
        {entry.type === 'file' && (
          <a
            href={downloadUrl(props.projectId, path)}
            download={entry.name}
            aria-label={`Descargar ${entry.name}`}
            title="Descargar"
            className="mr-1 grid size-9 shrink-0 place-items-center rounded-lg text-zinc-500 hover:bg-zinc-800 hover:text-zinc-100 lg:size-7"
          >
            <Icon name="download" className="size-4" />
          </a>
        )}
      </div>
      {isOpen && <Folder {...props} depth={depth + 1} />}
    </li>
  );
}
