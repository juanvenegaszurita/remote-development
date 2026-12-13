import { useMemo } from 'react';
import { parseBlocks, splitRows, unifiedRows, type Cell, type LineKind } from '../diff/rows.js';

const lineStyle: Record<LineKind, string> = {
  insert: 'bg-emerald-500/10 text-emerald-100',
  delete: 'bg-red-500/10 text-red-100',
  context: 'text-zinc-400',
};
const sign: Record<LineKind, string> = { insert: '+', delete: '−', context: ' ' };

const number = 'select-none px-1.5 text-right text-zinc-600 tabular-nums';
// Long lines wrap: no sideways scrolling on the phone.
const text = 'min-w-0 px-2 whitespace-pre-wrap [overflow-wrap:anywhere]';

function Hunk({ text: header }: { text: string }) {
  return (
    <div className="bg-sky-500/5 px-2 py-1 text-sky-300/80 select-none" role="separator">
      {header}
    </div>
  );
}

/** One file's patch, unified (phone) or side by side (desktop). Text is never HTML. */
export function DiffViewer({ patch, layout }: { patch: string; layout: 'split' | 'unified' }) {
  const blocks = useMemo(() => parseBlocks(patch), [patch]);
  if (blocks.length === 0) {
    return (
      <p className="px-3 py-2 text-xs text-zinc-500">
        Sin líneas que mostrar (solo cambió el modo o el nombre).
      </p>
    );
  }
  return layout === 'unified' ? <Unified blocks={blocks} /> : <Split blocks={blocks} />;
}

function Unified({ blocks }: { blocks: ReturnType<typeof parseBlocks> }) {
  const rows = useMemo(() => unifiedRows(blocks), [blocks]);
  return (
    <div className="font-mono text-xs leading-5">
      {rows.map((row, i) =>
        row.kind === 'hunk' ? (
          <Hunk key={i} text={row.text} />
        ) : (
          <div
            key={i}
            className={`grid grid-cols-[2.5rem_2.5rem_1ch_minmax(0,1fr)] ${lineStyle[row.kind]}`}
          >
            <span className={number}>{row.old ?? ''}</span>
            <span className={number}>{row.new ?? ''}</span>
            <span className="select-none" aria-hidden="true">
              {sign[row.kind]}
            </span>
            <span className={text}>{row.text === '' ? ' ' : row.text}</span>
          </div>
        ),
      )}
    </div>
  );
}

function Side({ cell, left }: { cell: Cell | null; left?: boolean }) {
  const edge = left ? 'border-r border-zinc-800' : '';
  if (!cell) return <div className={`bg-zinc-900/60 ${edge}`} />;
  return (
    <div className={`grid grid-cols-[2.5rem_minmax(0,1fr)] ${lineStyle[cell.kind]} ${edge}`}>
      <span className={number}>{cell.number}</span>
      <span className={text}>{cell.text === '' ? ' ' : cell.text}</span>
    </div>
  );
}

function Split({ blocks }: { blocks: ReturnType<typeof parseBlocks> }) {
  const rows = useMemo(() => splitRows(blocks), [blocks]);
  return (
    <div className="font-mono text-xs leading-5">
      {rows.map((row, i) =>
        row.kind === 'hunk' ? (
          <Hunk key={i} text={row.text} />
        ) : (
          <div key={i} className="grid grid-cols-2">
            <Side cell={row.left} left />
            <Side cell={row.right} />
          </div>
        ),
      )}
    </div>
  );
}
