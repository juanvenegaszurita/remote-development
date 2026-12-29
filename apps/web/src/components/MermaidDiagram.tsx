import { useEffect, useId, useState } from 'react';
import type MermaidApi from 'mermaid';
import { useTheme, type ResolvedTheme } from '../theme.js';

type Mermaid = typeof MermaidApi;
let loading: Promise<Mermaid> | null = null;

/** mermaid is big: it is downloaded the first time a diagram is shown. */
function loadMermaid(): Promise<Mermaid> {
  loading ??= import('mermaid').then(({ default: mermaid }) => mermaid);
  return loading;
}

/** Said before each drawing: the palette can change between two of them (F41). */
function configure(mermaid: Mermaid, theme: ResolvedTheme): void {
  mermaid.initialize({
    startOnLoad: false,
    // Labels are text: no HTML, no scripts, no click handlers.
    securityLevel: 'strict',
    theme: theme === 'dark' ? 'dark' : 'default',
    suppressErrorRendering: true,
    flowchart: { htmlLabels: false },
  });
}

let renders = 0;

/** A Mermaid diagram drawn as SVG. A diagram that does not parse shows mermaid's error. */
export function MermaidDiagram({ source, label }: { source: string; label: string }) {
  const base = useId().replace(/[^A-Za-z0-9]/g, '');
  const { theme } = useTheme();
  const [state, setState] = useState<
    { status: 'loading' } | { status: 'ready'; svg: string } | { status: 'error'; message: string }
  >({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    const id = `mmd-${base}-${++renders}`;
    loadMermaid()
      .then((mermaid) => {
        configure(mermaid, theme);
        return mermaid.render(id, source);
      })
      .then(
        ({ svg }) => {
          if (!cancelled) setState({ status: 'ready', svg });
        },
        (error: unknown) => {
          if (!cancelled) {
            setState({
              status: 'error',
              message: error instanceof Error ? (error.message.split('\n')[0] ?? '') : '',
            });
          }
        },
      );
    return () => {
      cancelled = true;
    };
  }, [source, base, theme]);

  if (state.status === 'loading') {
    return <div className="h-24 animate-pulse rounded-xl bg-zinc-900" aria-busy="true" />;
  }
  if (state.status === 'error') {
    return (
      <p className="rounded-xl bg-zinc-900 p-3 text-xs text-amber-300">
        Mermaid no pudo dibujar el diagrama{state.message ? `: ${state.message}` : '.'}
      </p>
    );
  }
  return (
    <div
      role="img"
      aria-label={label}
      className="overflow-x-auto rounded-xl bg-zinc-950 p-3 ring-1 ring-zinc-800 [&_svg]:mx-auto [&_svg]:h-auto [&_svg]:max-w-full"
      // SVG produced by mermaid with securityLevel 'strict' (sanitized by its DOMPurify).
      dangerouslySetInnerHTML={{ __html: state.svg }}
    />
  );
}
