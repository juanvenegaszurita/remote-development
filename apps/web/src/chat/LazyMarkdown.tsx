import { lazy, Suspense } from 'react';

/** Plain text while the Markdown chunk loads, or if it cannot load (offline, first visit). */
function PlainText({ text }: { text: string }) {
  return <div className="md break-words whitespace-pre-wrap">{text}</div>;
}

// react-markdown and remark are most of the bundle: they load after the first paint.
const Markdown = lazy(() =>
  import('./Markdown.js').then(
    (module) => ({ default: module.Markdown }),
    () => ({ default: PlainText }),
  ),
);

export function LazyMarkdown({ text }: { text: string }) {
  return (
    <Suspense fallback={<PlainText text={text} />}>
      <Markdown text={text} />
    </Suspense>
  );
}
