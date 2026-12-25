import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import type { FileContent } from '@devpod/shared';
import { ApiError } from '../api.js';
import { LazyMarkdown } from '../chat/LazyMarkdown.js';
import { dropDraft, getDraft, setDraft } from '../files/drafts.js';
import {
  fileName,
  formatSize,
  languageOf,
  parseTable,
  previewOf,
  resolveLink,
  separatorOf,
  type Preview,
} from '../files/kinds.js';
import { downloadUrl, saveFile, useFile } from '../hooks/useFiles.js';
import { routeHash } from '../route.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { EmptyState } from './EmptyState.js';
import { Icon } from './Icon.js';

// CodeMirror and its languages are only downloaded when someone edits a file.
const CodeEditor = lazy(() => import('../files/CodeEditor.js'));

const MAX_TABLE_ROWS = 1000;

function PlainCode({ text }: { text: string; language?: string }) {
  return (
    <pre className="p-3 font-mono text-xs leading-5 [overflow-wrap:anywhere] whitespace-pre-wrap text-zinc-300">
      {text}
    </pre>
  );
}

// The highlighter loads with the first file, or never if there is no connection.
const CodeView = lazy(() =>
  import('../files/CodeView.js').then(
    (module) => ({ default: module.CodeView }),
    () => ({ default: PlainCode }),
  ),
);

function Picture({ src, alt }: { src: string; alt: string }) {
  return (
    <div className="flex justify-center p-4">
      {/* A mid tone: transparent logos are visible whether they are black or white. */}
      <img src={src} alt={alt} className="max-w-full rounded-lg bg-zinc-400" />
    </div>
  );
}

/** An image of the project inside a Markdown file. */
function ProjectImage({ projectId, path, alt }: { projectId: string; path: string; alt: string }) {
  const state = useFile(projectId, path, 0);
  const file = state.status === 'ready' ? state.data : null;
  if (file?.kind === 'image') {
    return <img src={`data:${file.mediaType};base64,${file.data}`} alt={alt} />;
  }
  if (file?.kind === 'text' && previewOf(path) === 'svg') {
    return <img src={svgUrl(file.text)} alt={alt} />;
  }
  return <span className="text-zinc-500">[{alt || fileName(path)}]</span>;
}

/** As an <img>, an SVG cannot run scripts nor load anything. */
const svgUrl = (text: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`;

/** Links and images of the project work from inside the file. */
function MarkdownFile({
  projectId,
  path,
  text,
}: {
  projectId: string;
  path: string;
  text: string;
}) {
  const linkTo = useCallback(
    (href: string) => {
      const file = resolveLink(path, href);
      return file === null ? null : routeHash({ name: 'project', projectId, tab: 'files', file });
    },
    [projectId, path],
  );
  const image = useCallback(
    (src: string, alt: string) => {
      const target = resolveLink(path, src);
      return target === null ? null : (
        <ProjectImage projectId={projectId} path={target} alt={alt} />
      );
    },
    [projectId, path],
  );
  return (
    <div className="p-4 text-sm">
      <LazyMarkdown text={text} linkTo={linkTo} image={image} />
    </div>
  );
}

function Table({ path, text }: { path: string; text: string }) {
  const rows = useMemo(() => parseTable(text, separatorOf(path, text)), [path, text]);
  const [head = [], ...body] = rows;
  return (
    <div className="overflow-x-auto p-3">
      <table className="text-left text-xs">
        <thead>
          <tr>
            {head.map((cell, i) => (
              <th key={i} className="border border-zinc-800 bg-zinc-900 px-2 py-1 font-medium">
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="text-zinc-300">
          {body.slice(0, MAX_TABLE_ROWS).map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td key={j} className="border border-zinc-800 px-2 py-1 align-top">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {body.length > MAX_TABLE_ROWS && (
        <p className="pt-2 text-xs text-zinc-500">
          Se muestran las primeras {MAX_TABLE_ROWS} filas de {body.length}.
        </p>
      )}
    </div>
  );
}

function Body({
  projectId,
  file,
  preview,
}: {
  projectId: string;
  file: FileContent;
  preview: Preview | null;
}) {
  if (file.kind === 'image') {
    return <Picture src={`data:${file.mediaType};base64,${file.data}`} alt={fileName(file.path)} />;
  }
  if (file.kind === 'binary') {
    return (
      <EmptyState icon="file" title="Sin vista previa">
        {file.reason === 'too_large'
          ? 'La imagen es muy grande para mostrarla aquí (más de 5 MB).'
          : 'Es un archivo binario.'}
      </EmptyState>
    );
  }
  if (file.text === '') return <p className="p-4 text-xs text-zinc-500">El archivo está vacío.</p>;
  switch (preview) {
    case 'markdown':
      return <MarkdownFile projectId={projectId} path={file.path} text={file.text} />;
    case 'svg':
      return <Picture src={svgUrl(file.text)} alt={fileName(file.path)} />;
    case 'table':
      return <Table path={file.path} text={file.text} />;
    default:
      return (
        <Suspense fallback={<PlainCode text={file.text} />}>
          <CodeView text={file.text} language={languageOf(file.path)} />
        </Suspense>
      );
  }
}

/** One file of the project, shown as its extension asks. Mount it with `key={path}`. */
export function FileView({
  projectId,
  path,
  version,
  onClose,
}: {
  projectId: string;
  path: string;
  version: number;
  /** Back to the tree, where they do not fit side by side. */
  onClose: () => void;
}) {
  const [saved, setSaved] = useState(0);
  const state = useFile(projectId, path, version + saved);
  const [asCode, setAsCode] = useState(false);
  const file = state.status === 'ready' ? state.data : null;
  const edit = useEditing(projectId, path, file, () => setSaved((n) => n + 1));
  // Half an SVG cannot be drawn.
  const preview =
    file?.kind === 'text' && !(file.truncated && previewOf(path) === 'svg')
      ? previewOf(path)
      : null;
  const folder = path.slice(0, path.length - fileName(path).length);
  return (
    <section aria-label={`Archivo ${path}`} className="flex h-full min-h-0 min-w-0 flex-col">
      <header className="flex min-h-11 items-center gap-2 border-b border-zinc-800 pr-3 pl-1">
        <button
          type="button"
          onClick={onClose}
          aria-label="Volver a los archivos"
          className="grid size-10 shrink-0 place-items-center rounded-lg text-zinc-400 hover:bg-zinc-900 @2xl:hidden"
        >
          <Icon name="back" className="size-4" />
        </button>
        <p className="min-w-0 flex-1 truncate font-mono text-xs @2xl:pl-3" title={path}>
          <span className="text-zinc-500">{folder}</span>
          <span className="text-zinc-100">{fileName(path)}</span>
          {edit.dirty && (
            <span role="img" aria-label="Cambios sin guardar" className="pl-1.5 text-amber-300">
              ●
            </span>
          )}
        </p>
        {file && (
          <span className="shrink-0 text-xs text-zinc-500 tabular-nums">
            {formatSize(file.size)}
          </span>
        )}
        {/* The file as it is: also when only part of it is shown, or it has no preview. */}
        {file && (
          <a
            href={downloadUrl(projectId, path)}
            download={fileName(path)}
            aria-label={`Descargar ${fileName(path)}`}
            title="Descargar"
            className="grid size-8 shrink-0 place-items-center rounded-lg text-zinc-400 ring-1 ring-zinc-800 hover:text-zinc-100"
          >
            <Icon name="download" className="size-4" />
          </a>
        )}
        {file?.kind === 'text' && file.editable && !edit.editing && (
          <button
            type="button"
            onClick={() => edit.start(file)}
            className="flex h-8 shrink-0 items-center gap-1 rounded-lg px-2 text-xs text-zinc-300 ring-1 ring-zinc-700 hover:text-zinc-100"
          >
            <Icon name="edit" className="size-3.5" />
            Editar
          </button>
        )}
        {edit.editing && (
          <>
            <button
              type="button"
              onClick={() => void edit.save(false)}
              disabled={!edit.dirty || edit.saving}
              title="Guardar (Ctrl+S)"
              className="h-8 shrink-0 rounded-lg bg-sky-600 px-3 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-40"
            >
              {edit.saving ? 'Guardando…' : 'Guardar'}
            </button>
            <button
              type="button"
              onClick={edit.cancel}
              className="h-8 shrink-0 rounded-lg px-2 text-xs text-zinc-400 ring-1 ring-zinc-800 hover:text-zinc-100"
            >
              {edit.dirty ? 'Cancelar' : 'Cerrar'}
            </button>
          </>
        )}
        {preview && !edit.editing && (
          <button
            type="button"
            onClick={() => setAsCode((on) => !on)}
            aria-pressed={asCode}
            className="h-8 shrink-0 rounded-lg px-2 text-xs text-zinc-400 ring-1 ring-zinc-800 hover:text-zinc-100 aria-pressed:bg-zinc-800 aria-pressed:text-zinc-100"
          >
            Código
          </button>
        )}
      </header>
      {edit.editing && <EditNotices edit={edit} />}
      <div className={`min-h-0 flex-1 ${edit.editing ? 'overflow-hidden' : 'overflow-y-auto'}`}>
        {edit.session ? (
          <Suspense fallback={<div className="h-full" aria-busy="true" />}>
            <CodeEditor
              key={edit.session.id}
              path={path}
              initialText={edit.session.initial}
              onChange={edit.change}
              onSave={() => void edit.save(false)}
            />
          </Suspense>
        ) : state.status === 'loading' ? (
          <div className="h-full" aria-busy="true" />
        ) : state.status === 'error' ? (
          <EmptyState icon="file" title="No se pudo abrir el archivo">
            {state.message}
          </EmptyState>
        ) : (
          <>
            {state.data.kind === 'text' && state.data.truncated && (
              <p className="border-b border-zinc-800 px-4 py-2 text-xs text-amber-300">
                El archivo es muy grande: se muestran los primeros 512 KB.
              </p>
            )}
            <Body projectId={projectId} file={state.data} preview={asCode ? null : preview} />
          </>
        )}
      </div>
      {edit.confirmDiscard && (
        <ConfirmDialog
          title="¿Descartar los cambios?"
          confirmLabel="Descartar"
          busyLabel="Descartando…"
          busy={false}
          error={null}
          onConfirm={edit.discard}
          onCancel={edit.keepEditing}
        >
          Lo que escribiste en este archivo y no guardaste se pierde.
        </ConfirmDialog>
      )}
    </section>
  );
}

/** What the editor has to say: the file changed, Claude is working, a save failed. */
function EditNotices({ edit }: { edit: Editing }) {
  const note = 'flex flex-wrap items-center gap-2 border-b px-4 py-2 text-xs';
  const action =
    'rounded-md px-2 py-1 font-medium ring-1 ring-current/40 hover:bg-white/10 disabled:opacity-50';
  return (
    <>
      {edit.changedOutside && edit.error?.code !== 'file_changed' && (
        <p role="status" className={`${note} border-amber-500/30 bg-amber-500/10 text-amber-200`}>
          El archivo cambió en el proyecto mientras lo editabas. Si guardas, se te pedirá confirmar.
        </p>
      )}
      {edit.error && (
        <div role="alert" className={`${note} border-red-500/30 bg-red-500/10 text-red-200`}>
          <span className="min-w-0 flex-1">{edit.error.message}</span>
          {edit.error.code === 'file_changed' && (
            <>
              <button type="button" className={action} onClick={() => void edit.save(true)}>
                Guardar de todos modos
              </button>
              <button type="button" className={action} onClick={edit.discard}>
                Descartar lo mío
              </button>
            </>
          )}
        </div>
      )}
      {edit.justSaved && !edit.dirty && !edit.error && (
        <p
          role="status"
          className={`${note} border-emerald-500/30 bg-emerald-500/10 text-emerald-200`}
        >
          Guardado. El cambio aparece en la pestaña Cambios.
        </p>
      )}
    </>
  );
}

type TextFile = Extract<FileContent, { kind: 'text' }>;

interface Editing {
  /** The editor is open (a draft that was left unsaved reopens it). */
  editing: boolean;
  session: { id: number; initial: string } | null;
  dirty: boolean;
  saving: boolean;
  justSaved: boolean;
  error: { code: string; message: string } | null;
  /** The file in the project is no longer the one these edits started from. */
  changedOutside: boolean;
  confirmDiscard: boolean;
  start: (file: TextFile) => void;
  change: (text: string) => void;
  save: (force: boolean) => Promise<void>;
  cancel: () => void;
  discard: () => void;
  keepEditing: () => void;
}

/** The edit state of one file (F26): its draft, saving, and leaving without losing work. */
function useEditing(
  projectId: string,
  path: string,
  file: FileContent | null,
  onSaved: () => void,
): Editing {
  const [session, setSession] = useState<{ id: number; initial: string } | null>(null);
  const [base, setBase] = useState('');
  const [clean, setClean] = useState('');
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [error, setError] = useState<Editing['error']>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [restored, setRestored] = useState(false);

  const open = (initial: string, from: string, current: string) => {
    setSession((previous) => ({ id: (previous?.id ?? 0) + 1, initial }));
    setBase(from);
    setClean(current);
    setText(initial);
    setError(null);
    setJustSaved(false);
  };

  // Unsaved edits of an earlier visit to this file come back as they were, once, when the file
  // has loaded.
  if (!restored && file) {
    setRestored(true);
    const draft = getDraft(projectId, path);
    if (draft && file.kind === 'text') open(draft.text, draft.base, file.text);
  }

  const dirty = session !== null && text !== clean;

  // Closing the page with unsaved edits asks first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const close = () => {
    dropDraft(projectId, path);
    setSession(null);
    setConfirmDiscard(false);
    setError(null);
    setJustSaved(false);
  };

  return {
    editing: session !== null,
    session,
    dirty,
    saving,
    justSaved,
    error,
    changedOutside: session !== null && file?.kind === 'text' && file.version !== base,
    confirmDiscard,
    start: (opened) => open(opened.text, opened.version, opened.text),
    change: (next) => {
      setText(next);
      setJustSaved(false);
      if (next === clean) dropDraft(projectId, path);
      else setDraft(projectId, path, { text: next, base });
    },
    save: async (force) => {
      if (saving || (!dirty && !force)) return;
      const sent = text;
      setSaving(true);
      setError(null);
      try {
        const result = await saveFile(projectId, path, sent, base, force);
        setBase(result.version);
        setClean(sent);
        setJustSaved(true);
        if (text === sent) dropDraft(projectId, path);
        onSaved();
      } catch (failure) {
        setError(
          failure instanceof ApiError
            ? { code: failure.code, message: failure.message }
            : {
                code: 'network',
                message: 'No se pudo guardar. Revisa tu conexión e inténtalo de nuevo.',
              },
        );
      } finally {
        setSaving(false);
      }
    },
    cancel: () => (dirty ? setConfirmDiscard(true) : close()),
    discard: close,
    keepEditing: () => setConfirmDiscard(false),
  };
}
