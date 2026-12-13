import { useRef, useState, type KeyboardEvent } from 'react';
import { MAX_USER_MESSAGE_LENGTH } from '@devpod/shared';
import { Icon } from '../components/Icon.js';
import { useMediaQuery } from '../hooks/useMediaQuery.js';

export function Composer(props: {
  disabled: boolean;
  running: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
}) {
  const [text, setText] = useState('');
  const area = useRef<HTMLTextAreaElement>(null);
  // On touch screens Enter is a new line; with a keyboard, Enter sends and Shift+Enter breaks.
  const touch = useMediaQuery('(pointer: coarse)');
  const empty = text.trim() === '';

  const grow = () => {
    const el = area.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  };

  const submit = () => {
    if (empty || props.disabled) return;
    props.onSend(text);
    setText('');
    requestAnimationFrame(grow);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !touch && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  };

  const showStop = props.running && empty;

  return (
    <form
      className="mx-auto w-full max-w-3xl px-3 pt-2 pb-3"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <div className="flex items-end gap-2 rounded-2xl bg-zinc-900 p-2 ring-1 ring-zinc-800 focus-within:ring-zinc-600">
        <textarea
          ref={area}
          rows={1}
          value={text}
          maxLength={MAX_USER_MESSAGE_LENGTH}
          onChange={(e) => {
            setText(e.target.value);
            grow();
          }}
          onKeyDown={onKeyDown}
          enterKeyHint={touch ? 'enter' : 'send'}
          placeholder={props.running ? 'Escribe otro mensaje…' : 'Escribe un mensaje…'}
          aria-label="Mensaje para Claude"
          className="max-h-[200px] min-h-10 flex-1 resize-none bg-transparent px-2 py-2 text-base text-zinc-100 placeholder:text-zinc-500 focus:outline-none lg:text-sm"
        />
        {showStop ? (
          <button
            type="button"
            onClick={props.onStop}
            aria-label="Detener"
            title="Detener"
            className="grid size-10 shrink-0 place-items-center rounded-xl bg-red-500/15 text-red-300 ring-1 ring-red-500/40 hover:bg-red-500/25"
          >
            <span className="size-3 rounded-[3px] bg-current" aria-hidden="true" />
          </button>
        ) : (
          <button
            type="submit"
            disabled={empty || props.disabled}
            aria-label="Enviar"
            className="grid size-10 shrink-0 place-items-center rounded-xl bg-emerald-500 text-emerald-950 disabled:opacity-40"
          >
            <Icon name="send" className="size-5" />
          </button>
        )}
      </div>
    </form>
  );
}
