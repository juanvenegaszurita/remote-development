// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Composer } from './chat/Composer.js';
import { SILENCE_MS } from './hooks/useDictation.js';

/** A recognizer like the browser's, driven by hand. */
class FakeRecognition {
  static last: FakeRecognition | null = null;
  lang = '';
  continuous = true;
  interimResults = false;
  onresult: ((event: { results: Array<Array<{ transcript: string }>> }) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  started = false;
  aborted = false;
  constructor() {
    FakeRecognition.last = this;
  }
  start() {
    this.started = true;
  }
  stop() {
    this.onend?.();
  }
  abort() {
    this.aborted = true;
  }
  say(...phrases: string[]) {
    this.onresult?.({ results: phrases.map((transcript) => [{ transcript }]) });
  }
}

const listener = (): FakeRecognition => {
  if (!FakeRecognition.last) throw new Error('nobody is listening');
  return FakeRecognition.last;
};
const onSend = vi.fn();
const onStop = vi.fn();
const box = () => screen.getByLabelText('Mensaje para Claude') as HTMLTextAreaElement;
const mic = () => screen.getByRole('button', { name: /Dictar por voz|Escuchando/ });
const open = (props: { disabled?: boolean; running?: boolean } = {}) =>
  render(
    <Composer
      disabled={props.disabled ?? false}
      running={props.running ?? false}
      onSend={onSend}
      onStop={onStop}
    />,
  );

beforeEach(() => {
  vi.useFakeTimers();
  FakeRecognition.last = null;
  onSend.mockReset();
  vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('dictation by voice in the chat (F29)', () => {
  it('takes no room under the message box unless it has something to say', () => {
    open();
    const note = screen.getByRole('status');
    expect(note.className).toContain('sr-only');
    fireEvent.click(mic());
    expect(screen.getByRole('status').className).not.toContain('sr-only');
  });

  it('has no microphone where the browser cannot recognize speech', () => {
    vi.stubGlobal('webkitSpeechRecognition', undefined);
    open();
    expect(screen.queryByRole('button', { name: /Dictar por voz/ })).toBeNull();
    // The rest of the box works as always.
    expect(screen.getByRole('button', { name: 'Enviar' })).toBeTruthy();
  });

  it('listens in Spanish, shows the words as they come, and sends them when the person stops', () => {
    open();
    fireEvent.click(mic());
    const recognition = listener();
    expect(recognition.started).toBe(true);
    expect(recognition.lang).toMatch(/^es/);
    expect(recognition.continuous).toBe(false);
    expect(recognition.interimResults).toBe(true);
    expect(screen.getByText(/Escuchando… se envía al dejar de hablar/)).toBeTruthy();
    expect(box().placeholder).toBe('Escuchando…');

    act(() => recognition.say('crea un archivo'));
    expect(box().value).toBe('crea un archivo');
    act(() => recognition.say('crea un archivo de prueba'));
    expect(box().value).toBe('crea un archivo de prueba');
    expect(onSend).not.toHaveBeenCalled();

    // The browser ends the phrase when the voice stops.
    act(() => recognition.stop());
    expect(onSend).toHaveBeenCalledExactlyOnceWith('crea un archivo de prueba');
    expect(box().value).toBe('');
    expect(screen.queryByText(/Escuchando…/)).toBeNull();
  });

  it('ends by itself after a quiet while even if the browser does not', () => {
    open();
    fireEvent.click(mic());
    act(() => listener().say('hola'));
    act(() => vi.advanceTimersByTime(SILENCE_MS - 100));
    expect(onSend).not.toHaveBeenCalled();
    // More words: the quiet starts over.
    act(() => listener().say('hola mundo'));
    act(() => vi.advanceTimersByTime(SILENCE_MS - 100));
    expect(onSend).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(200));
    expect(onSend).toHaveBeenCalledExactlyOnceWith('hola mundo');
  });

  it('the words go after what was already written', () => {
    open();
    fireEvent.change(box(), { target: { value: 'Revisa esto:' } });
    fireEvent.click(mic());
    act(() => listener().say('el botón de guardar'));
    expect(box().value).toBe('Revisa esto: el botón de guardar');
    act(() => listener().stop());
    expect(onSend).toHaveBeenCalledExactlyOnceWith('Revisa esto: el botón de guardar');
  });

  it('pressing the microphone again cancels: nothing is sent and the words stay to be edited', () => {
    open();
    fireEvent.click(mic());
    act(() => listener().say('esto no'));
    fireEvent.click(screen.getByRole('button', { name: /Escuchando/ }));
    expect(onSend).not.toHaveBeenCalled();
    expect(box().value).toBe('esto no');
    expect(screen.queryByText(/Escuchando… se envía/)).toBeNull();
  });

  it('silence sends nothing and says so', () => {
    open();
    fireEvent.click(mic());
    act(() => listener().onerror?.({ error: 'no-speech' }));
    act(() => listener().stop());
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('No se oyó nada. Inténtalo de nuevo.');
  });

  it('a denied microphone says how to fix it', () => {
    open();
    fireEvent.click(mic());
    act(() => listener().onerror?.({ error: 'not-allowed' }));
    act(() => listener().stop());
    expect(screen.getByRole('alert').textContent).toMatch(/Permítelo en los ajustes del sitio/);
  });

  it('if the chat cannot take a message now, the words stay in the box', () => {
    open({ disabled: true });
    // The microphone is off too while the chat is closed.
    expect((mic() as HTMLButtonElement).disabled).toBe(true);
  });

  it('while Claude works it still dictates, and the message goes to the queue', () => {
    open({ running: true });
    fireEvent.click(mic());
    act(() => listener().say('y también esto'));
    act(() => listener().stop());
    expect(onSend).toHaveBeenCalledExactlyOnceWith('y también esto');
  });

  it('leaving the chat turns the microphone off and sends nothing', () => {
    const { unmount } = open();
    fireEvent.click(mic());
    const recognition = listener();
    act(() => recognition.say('hola'));
    unmount();
    expect(recognition.aborted).toBe(true);
    act(() => vi.advanceTimersByTime(60_000));
    expect(onSend).not.toHaveBeenCalled();
  });
});
