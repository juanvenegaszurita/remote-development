import type { MessageContent } from '@devpod/shared';

type Tool = Extract<MessageContent, { kind: 'tool' }>;

export function ToolCard({ tool }: { tool: Tool }) {
  const { result } = tool;
  const state = result === null ? 'running' : result.isError ? 'error' : 'ok';
  const dot = {
    running: 'bg-amber-400 animate-pulse',
    ok: 'bg-emerald-400',
    error: 'bg-red-400',
  }[state];
  return (
    <details className="group rounded-xl bg-zinc-900/60 ring-1 ring-zinc-800 open:bg-zinc-900">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm select-none">
        <span className={`size-1.5 shrink-0 rounded-full ${dot}`} aria-hidden="true" />
        <span className="shrink-0 font-medium text-zinc-300">{tool.name}</span>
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
  );
}
