import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { MAX_USER_MESSAGE_LENGTH } from '@devpod/shared';
import { Icon } from '../components/Icon.js';
import { useDictation } from '../hooks/useDictation.js';
import { useMediaQuery } from '../hooks/useMediaQuery.js';
import { recallMessage, rememberMessage } from './messageDraft.js';

export function Composer(props: {
  disabled: boolean;
  running: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
  /**
   * Where the unsent message is kept (F37): what is written stays when the chat is left and
   * comes back, and survives the page reloading to update.
   */
  draftKey?: string;
}) {
  const [text, setTextState] = useState(() =>
    props.draftKey ? recallMessage(props.draftKey) : '',
  );
  const setText = (value: string) => {
    setTextState(value);
    if (props.draftKey) rememberMessage(props.draftKey, value);
  };
  const area = useRef<HTMLTextAreaElement>(null);
  // On touch screens Enter is a new line; with a keyboard, Enter sends and Shift+Enter breaks.
  const touch = useMediaQuery('(pointer: coarse)');
  const empty = text.trim() === '';
  // What was in the box before dictating: the spoken words go after it.
  const before = useRef('');
  const withSpoken = (spoken: string) =>
    `${before.current}${before.current === '' || spoken === '' ? '' : ' '}${spoken}`.slice(
      0,
      MAX_USER_MESSAGE_LENGTH,
    );
  const dictation = useDictation({
    onText: (spoken) => {
      setText(withSpoken(spoken));
      requestAnimationFrame(grow);
    },
    // Stopped talking: it goes out by itself. If the chat cannot take it now, it stays in the box.
    onDone: (spoken) => {
      if (props.disabled) return;
      props.onSend(withSpoken(spoken));
      setText('');
      requestAnimationFrame(grow);
    },
  });
  const toggleDictation = () => {
    if (dictation.listening) {
      dictation.stop(true);
      return;
    }
    before.current = text.trim();
    dictation.start();
  };

  const grow = () => {
    const el = area.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  };
  // A message that comes back is already tall.
  useLayoutEffect(() => {
    const el = area.current;
    if (el && el.value !== '') {
      el.style.height = 'auto';
      el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
    }
  }, []);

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
          placeholder={
            dictation.listening
              ? 'Escuchando…'
              : props.running
                ? 'Escribe otro mensaje…'
                : 'Escribe un mensaje…'
          }
          aria-label="Mensaje para Claude"
          className="max-h-[200px] min-h-10 flex-1 resize-none bg-transparent px-2 py-2 text-base text-zinc-100 placeholder:text-zinc-500 focus:outline-none lg:text-sm"
        />
        {dictation.supported && (
          <button
            type="button"
            onClick={toggleDictation}
            disabled={props.disabled && !dictation.listening}
            aria-pressed={dictation.listening}
            aria-label={
              dictation.listening
                ? 'Escuchando: toca para cancelar el dictado'
                : 'Dictar por voz (se envía al dejar de hablar)'
            }
            title={
              dictation.listening
                ? 'Toca para cancelar'
                : 'Dictar por voz. El audio lo procesa el servicio de voz de tu navegador.'
            }
            className={`grid size-10 shrink-0 place-items-center rounded-xl ring-1 disabled:opacity-40 ${
              dictation.listening
                ? 'animate-pulse bg-red-500/20 text-red-200 ring-red-500/50'
                : 'text-zinc-300 ring-zinc-700 hover:text-zinc-100'
            }`}
          >
            <Icon name="mic" className="size-5" />
          </button>
        )}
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
      <p
        aria-live="polite"
        role={dictation.error ? 'alert' : 'status'}
        // Only takes room while it has something to say.
        className={dictation.listening || dictation.error ? 'px-2 pt-1 text-xs' : 'sr-only'}
      >
        {dictation.listening ? (
          <span className="text-red-300">Escuchando… se envía al dejar de hablar.</span>
        ) : (
          dictation.error && <span className="text-amber-300">{dictation.error}</span>
        )}
      </p>
    </form>
  );
}
