import { useEffect, useLayoutEffect, useRef } from 'react';
import type { MessageDto } from '@devpod/shared';
import { LazyMarkdown as Markdown } from './LazyMarkdown.js';
import { Notice } from './Notice.js';
import { ToolCard } from './ToolCard.js';
import { TurnEnd } from './TurnEnd.js';

function Message({ message }: { message: MessageDto }) {
  const { content } = message;
  switch (content.kind) {
    case 'text':
      return message.role === 'user' ? (
        <div className="flex justify-end">
          <p className="max-w-[85%] rounded-2xl rounded-br-md bg-zinc-800 px-3.5 py-2 break-words whitespace-pre-wrap">
            {content.text}
          </p>
        </div>
      ) : (
        <Markdown text={content.text} />
      );
    case 'tool':
      return <ToolCard tool={content} />;
    case 'notice':
      return <Notice notice={content} />;
    case 'turn_end':
      return <TurnEnd end={content} />;
  }
}

function Thinking() {
  return (
    <div className="flex items-center gap-1 py-1" aria-label="Claude está trabajando" role="status">
      {[0, 150, 300].map((delay) => (
        <span
          key={delay}
          className="size-1.5 animate-bounce rounded-full bg-zinc-500"
          style={{ animationDelay: `${delay}ms` }}
        />
      ))}
    </div>
  );
}

/** Distance from the bottom (px) under which new content keeps the view pinned. */
const STICK_PX = 80;

export function ChatStream(props: {
  messages: MessageDto[];
  liveText: string | null;
  running: boolean;
  queuedCount: number;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  /** Width of the last layout handled: a scroll at another one comes from the reflow, not the user. */
  const width = useRef(0);

  // After each render: follow the conversation unless the user scrolled up to read.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  });

  // The column changed its width, or it is shown again after being minimized.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      width.current = el.clientWidth;
      if (pinned.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const last = props.messages.at(-1);
  const toolRunning = last?.content.kind === 'tool' && last.content.result === null;

  return (
    <div
      ref={scroller}
      onScroll={(e) => {
        const el = e.currentTarget;
        if (el.clientWidth !== width.current) return;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX;
      }}
      className="h-full overflow-y-auto overscroll-contain"
    >
      <div className="mx-auto flex max-w-3xl flex-col gap-3 px-4 py-4" aria-live="polite">
        {props.messages.map((message) => (
          <Message key={message.id} message={message} />
        ))}
        {props.liveText ? <Markdown text={props.liveText} /> : null}
        {props.running && !props.liveText && !toolRunning && <Thinking />}
        {props.queuedCount > 0 && (
          <p className="text-center text-xs text-zinc-500">
            {props.queuedCount === 1
              ? '1 mensaje en cola'
              : `${props.queuedCount} mensajes en cola`}
          </p>
        )}
      </div>
    </div>
  );
}
