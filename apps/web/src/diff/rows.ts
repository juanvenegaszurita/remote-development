import { parse } from 'diff2html/lib-esm/diff-parser.js';

export type LineKind = 'insert' | 'delete' | 'context';

export interface Cell {
  kind: LineKind;
  number: number;
  text: string;
}

/** Unified: one row per line, with the old and new line numbers. */
export type UnifiedRow =
  | { kind: 'hunk'; text: string }
  | { kind: LineKind; old: number | null; new: number | null; text: string };

/** Side by side: the old line on the left, the new one on the right (either may be empty). */
export type SplitRow =
  { kind: 'hunk'; text: string } | { kind: 'pair'; left: Cell | null; right: Cell | null };

interface Line {
  kind: LineKind;
  old: number | null;
  new: number | null;
  text: string;
}

interface Block {
  header: string;
  lines: Line[];
}

/** Hunks of the first file of a git patch (the API sends one file per patch). */
export function parseBlocks(patch: string): Block[] {
  const [file] = parse(patch);
  if (!file) return [];
  return file.blocks.map((block) => ({
    header: block.header,
    lines: block.lines.map((line) => ({
      kind: line.type as LineKind,
      old: line.oldNumber ?? null,
      new: line.newNumber ?? null,
      // diff2html keeps the +/-/space prefix in the content.
      text: line.content.slice(1),
    })),
  }));
}

export function unifiedRows(blocks: Block[]): UnifiedRow[] {
  return blocks.flatMap((block): UnifiedRow[] => [
    { kind: 'hunk', text: block.header },
    ...block.lines.map((line) => ({ ...line })),
  ]);
}

export function splitRows(blocks: Block[]): SplitRow[] {
  const rows: SplitRow[] = [];
  for (const block of blocks) {
    rows.push({ kind: 'hunk', text: block.header });
    let deleted: Cell[] = [];
    let inserted: Cell[] = [];
    const flush = () => {
      for (let i = 0; i < Math.max(deleted.length, inserted.length); i++) {
        rows.push({ kind: 'pair', left: deleted[i] ?? null, right: inserted[i] ?? null });
      }
      deleted = [];
      inserted = [];
    };
    for (const line of block.lines) {
      if (line.kind === 'delete') {
        // A delete after inserts starts a new change group.
        if (inserted.length > 0) flush();
        deleted.push({ kind: 'delete', number: line.old ?? 0, text: line.text });
      } else if (line.kind === 'insert') {
        inserted.push({ kind: 'insert', number: line.new ?? 0, text: line.text });
      } else {
        flush();
        rows.push({
          kind: 'pair',
          left: { kind: 'context', number: line.old ?? 0, text: line.text },
          right: { kind: 'context', number: line.new ?? 0, text: line.text },
        });
      }
    }
    flush();
  }
  return rows;
}
