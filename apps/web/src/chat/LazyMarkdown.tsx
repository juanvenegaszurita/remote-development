import { lazy, Suspense } from 'react';
import type { MarkdownProps } from './Markdown.js';

/** Plain text while the Markdown chunk loads, or if it cannot load (offline, first visit). */
function PlainText({ text }: MarkdownProps) {
  return <div className="md break-words whitespace-pre-wrap">{text}</div>;
}

// react-markdown and remark are most of the bundle: they load after the first paint.
const Markdown = lazy(() =>
  import('./Markdown.js').then(
    (module) => ({ default: module.Markdown }),
    () => ({ default: PlainText }),
  ),
);

export function LazyMarkdown(props: MarkdownProps) {
  return (
    <Suspense fallback={<PlainText {...props} />}>
      <Markdown {...props} />
    </Suspense>
  );
}
