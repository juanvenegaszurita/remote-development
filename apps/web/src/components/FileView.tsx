import { lazy, Suspense, useCallback, useMemo, useState } from 'react';
import type { FileContent } from '@devpod/shared';
import { LazyMarkdown } from '../chat/LazyMarkdown.js';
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
import { downloadUrl, useFile } from '../hooks/useFiles.js';
import { routeHash } from '../route.js';
import { EmptyState } from './EmptyState.js';
import { Icon } from './Icon.js';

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
  const state = useFile(projectId, path, version);
  const [asCode, setAsCode] = useState(false);
  const file = state.status === 'ready' ? state.data : null;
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
        {preview && (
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
      <div className="min-h-0 flex-1 overflow-y-auto">
        {state.status === 'loading' ? (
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
    </section>
  );
}
