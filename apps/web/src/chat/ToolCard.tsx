import { useEffect, useState } from 'react';
import type { MessageContent, ToolImage } from '@devpod/shared';

type Tool = Extract<MessageContent, { kind: 'tool' }>;

export const toolImageUrl = (id: string): string => `/api/tool-images/${encodeURIComponent(id)}`;

/** Thumbnails of the images a tool returned (browser screenshots); one opens full size. */
function ToolImages({ images, name }: { images: ToolImage[]; name: string }) {
  const [open, setOpen] = useState<ToolImage | null>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  return (
    <>
      <div className="flex gap-2 overflow-x-auto px-3 pb-3">
        {images.map((image, index) => (
          <button
            key={image.id}
            type="button"
            onClick={() => setOpen(image)}
            className="shrink-0 overflow-hidden rounded-lg ring-1 ring-zinc-700 hover:ring-zinc-500 focus-visible:ring-2 focus-visible:ring-sky-400 focus-visible:outline-none"
            aria-label={`Ver en grande la captura ${index + 1} de ${name}`}
          >
            <img
              src={toolImageUrl(image.id)}
              alt={`Captura ${index + 1} de ${name}`}
              loading="lazy"
              className="h-28 w-auto max-w-64 object-cover object-top lg:h-36"
            />
          </button>
        ))}
      </div>
      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Captura de ${name}`}
          className="fixed inset-0 z-50 flex flex-col bg-black/90 p-2 sm:p-6"
          onClick={() => setOpen(null)}
        >
          <div className="flex justify-end gap-2 pb-2">
            <a
              href={toolImageUrl(open.id)}
              target="_blank"
              rel="noreferrer"
              onClick={(event) => event.stopPropagation()}
              className="rounded-lg px-3 py-1.5 text-sm text-zinc-300 ring-1 ring-zinc-700 hover:bg-zinc-800"
            >
              Abrir original
            </a>
            <button
              type="button"
              autoFocus
              onClick={() => setOpen(null)}
              className="rounded-lg px-3 py-1.5 text-sm text-zinc-100 ring-1 ring-zinc-700 hover:bg-zinc-800"
            >
              Cerrar
            </button>
          </div>
          <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto">
            <img
              src={toolImageUrl(open.id)}
              alt={`Captura de ${name} en grande`}
              className="max-h-full max-w-full object-contain"
              onClick={(event) => event.stopPropagation()}
            />
          </div>
        </div>
      )}
    </>
  );
}

/** `mcp__browser__browser_click` → `browser · browser_click`: MCP names are long on a phone. */
export const toolLabel = (name: string): string =>
  name.replace(/^mcp__([^_]+(?:_[^_]+)*?)__/, '$1 · ');

export function ToolCard({ tool }: { tool: Tool }) {
  const { result } = tool;
  const images = result?.images ?? [];
  const state = result === null ? 'running' : result.isError ? 'error' : 'ok';
  const dot = {
    running: 'bg-amber-400 animate-pulse',
    ok: 'bg-emerald-400',
    error: 'bg-red-400',
  }[state];
  return (
    <div className="rounded-xl bg-zinc-900/60 ring-1 ring-zinc-800 has-[details[open]]:bg-zinc-900">
      <details className="group">
        <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm select-none">
          <span className={`size-1.5 shrink-0 rounded-full ${dot}`} aria-hidden="true" />
          <span className="shrink-0 font-medium text-zinc-300" title={tool.name}>
            {toolLabel(tool.name)}
          </span>
          <span className="min-w-0 truncate font-mono text-xs text-zinc-500">{tool.summary}</span>
          <span className="sr-only">
            {state === 'running' ? 'en curso' : state === 'error' ? 'con error' : 'terminada'}
          </span>
          <svg
            viewBox="0 0 24 24"
            className="ml-auto size-4 shrink-0 text-zinc-500 transition-transform group-open:rotate-90"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            aria-hidden="true"
          >
            <path d="M9 6l6 6-6 6" />
          </svg>
        </summary>
        <div className="border-t border-zinc-800 px-3 py-2">
          {result === null ? (
            <p className="text-xs text-zinc-500">En curso…</p>
          ) : (
            <>
              <pre
                className={`max-h-72 overflow-auto font-mono text-xs leading-relaxed whitespace-pre ${
                  result.isError ? 'text-red-300' : 'text-zinc-400'
                }`}
              >
                {result.output === '' ? '(sin salida)' : result.output}
              </pre>
              {result.truncated && (
                <p className="mt-1 text-xs text-zinc-500">Salida recortada a 4000 caracteres.</p>
              )}
            </>
          )}
        </div>
      </details>
      {images.length > 0 && <ToolImages images={images} name={toolLabel(tool.name)} />}
    </div>
  );
}
