import { useMemo } from 'react';
import { highlightLines } from './highlight.js';

/** Code with line numbers and colors. Long lines wrap: no sideways scrolling on the phone. */
export function CodeView({ text, language }: { text: string; language: string }) {
  const lines = useMemo(() => highlightLines(text, language), [text, language]);
  return (
    <div className="code py-2 font-mono text-xs leading-5 text-zinc-300">
      {lines.map((html, i) => (
        <div key={i} className="code-line grid grid-cols-[3.25rem_minmax(0,1fr)]">
          <span className="pr-3 text-right text-zinc-600 tabular-nums select-none">{i + 1}</span>
          {/* Safe: highlightLines escapes the file's text. */}
          <span
            className="pr-3 whitespace-pre-wrap [overflow-wrap:anywhere]"
            dangerouslySetInnerHTML={{ __html: html === '' ? ' ' : html }}
          />
        </div>
      ))}
    </div>
  );
}
