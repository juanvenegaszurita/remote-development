import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/** The part of the browser's speech recognition (Web Speech API) this app uses. */
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: ResultEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
interface ResultEvent {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}
type RecognitionConstructor = new () => Recognition;

/** The browser's recognizer, if it has one (Chrome and Safari do; Firefox does not). */
function recognitionOf(): RecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const found = window as unknown as {
    SpeechRecognition?: RecognitionConstructor;
    webkitSpeechRecognition?: RecognitionConstructor;
  };
  return found.SpeechRecognition ?? found.webkitSpeechRecognition ?? null;
}

/** Quiet this long after the last words and the dictation ends by itself. */
export const SILENCE_MS = 1800;
/** Nobody said anything after pressing the microphone. */
const NOTHING_HEARD_MS = 8000;

const ERRORS: Readonly<Record<string, string>> = {
  'not-allowed': 'El navegador no dejó usar el micrófono. Permítelo en los ajustes del sitio.',
  'service-not-allowed':
    'El navegador no dejó usar el micrófono. Permítelo en los ajustes del sitio.',
  'audio-capture': 'No se encontró un micrófono.',
  network: 'No hay conexión con el servicio de voz del navegador.',
  'language-not-supported': 'El navegador no entiende ese idioma por voz.',
};

/** Spanish, in the person's own variant when the browser has one (es-CL, es-MX...). */
const languageOf = (): string =>
  typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('es')
    ? navigator.language
    : 'es-ES';

/**
 * Dictation by voice (F29). One press listens; when the person stops talking the browser (or the
 * quiet timer) ends it and `onDone` gets what was said. Pressing again while listening cancels:
 * the words stay in the box (through `onText`) but `onDone` is not called.
 */
export function useDictation(handlers: {
  /** What has been heard so far, while it is being said. */
  onText: (text: string) => void;
  /** Said and finished: send it. */
  onDone: (text: string) => void;
}) {
  const Recognizer = useMemo(() => recognitionOf(), []);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = useRef<Recognition | null>(null);
  const heard = useRef('');
  const cancelled = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });

  const stopIn = (ms: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => current.current?.stop(), ms);
  };

  const start = useCallback(() => {
    if (!Recognizer || current.current) return;
    const recognition = new Recognizer();
    recognition.lang = languageOf();
    // One phrase at a time: the browser ends it when the person stops talking.
    recognition.continuous = false;
    recognition.interimResults = true;
    heard.current = '';
    cancelled.current = false;
    recognition.onresult = (event) => {
      let text = '';
      for (let i = 0; i < event.results.length; i += 1) {
        text += event.results[i]?.[0]?.transcript ?? '';
      }
      heard.current = text.trim();
      latest.current.onText(heard.current);
      stopIn(SILENCE_MS);
    };
    recognition.onerror = (event) => {
      // "aborted" is us stopping it; "no-speech" is just a silent end.
      const message = ERRORS[event.error];
      if (message) setError(message);
      else if (event.error === 'no-speech') setError('No se oyó nada. Inténtalo de nuevo.');
    };
    recognition.onend = () => {
      clearTimeout(timer.current);
      current.current = null;
      setListening(false);
      if (!cancelled.current && heard.current !== '') latest.current.onDone(heard.current);
    };
    current.current = recognition;
    setError(null);
    try {
      recognition.start();
      setListening(true);
      stopIn(NOTHING_HEARD_MS);
    } catch {
      current.current = null;
      setError('No se pudo iniciar el dictado.');
    }
  }, [Recognizer]);

  /** Ends the dictation; with `cancel`, nothing is sent. */
  const stop = useCallback((cancel: boolean) => {
    cancelled.current = cancel;
    current.current?.stop();
  }, []);

  // Leaving the screen silences the microphone.
  useEffect(
    () => () => {
      cancelled.current = true;
      clearTimeout(timer.current);
      current.current?.abort();
    },
    [],
  );

  return { supported: Recognizer !== null, listening, error, start, stop };
}
