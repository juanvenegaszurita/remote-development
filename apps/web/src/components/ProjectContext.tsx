import { useEffect, useState } from 'react';
import {
  AI_CONTEXT_MAX,
  aiContextProposalSchema,
  aiContextSchema,
  type AiContext,
} from '@devpod/shared';
import { api, ApiError } from '../api.js';
import { ConfirmDialog } from './ConfirmDialog.js';

const url = (projectId: string) => `/api/projects/${encodeURIComponent(projectId)}/context`;
const messageOf = (error: unknown, fallback: string): string =>
  error instanceof ApiError ? error.message : fallback;

/**
 * What Claude and Cursor should know about the project in every conversation (F39): what it is,
 * its stack, its commands, its conventions, what not to touch. Saved in DevPod and put where each
 * AI reads it by itself; it applies from the next message of any conversation.
 */
export function ProjectContext({ projectId }: { projectId: string }) {
  const [saved, setSaved] = useState<AiContext | null>(null);
  const [text, setText] = useState('');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'saving' | 'proposing' | null>(null);
  const [note, setNote] = useState<{ kind: 'ok' | 'error'; message: string } | null>(null);
  const [replacing, setReplacing] = useState(false);

  useEffect(() => {
    let current = true;
    api(url(projectId), aiContextSchema).then(
      (data) => {
        if (!current) return;
        setSaved(data);
        setText(data.text);
      },
      (error: unknown) => current && setLoadError(messageOf(error, 'No se pudo leer el contexto.')),
    );
    return () => {
      current = false;
    };
  }, [projectId]);

  const over = text.length > AI_CONTEXT_MAX;
  const changed = saved !== null && text.trimEnd() !== saved.text;

  const save = () => {
    setBusy('saving');
    setNote(null);
    api(url(projectId), aiContextSchema, { method: 'PUT', body: { text } }).then(
      (data) => {
        setSaved(data);
        setText(data.text);
        setNote({
          kind: 'ok',
          message:
            data.text === ''
              ? 'Contexto quitado.'
              : 'Guardado. Vale desde el próximo mensaje de cualquier conversación.',
        });
        setBusy(null);
      },
      (error: unknown) => {
        setNote({ kind: 'error', message: messageOf(error, 'No se pudo guardar.') });
        setBusy(null);
      },
    );
  };

  const propose = () => {
    setReplacing(false);
    setBusy('proposing');
    setNote(null);
    api(`${url(projectId)}/proposal`, aiContextProposalSchema, { method: 'POST' }).then(
      (data) => {
        setText(data.text);
        setNote({
          kind: 'ok',
          message:
            'Borrador de Claude: revísalo y corrígelo. No se guarda hasta que pulses «Guardar contexto».',
        });
        setBusy(null);
      },
      (error: unknown) => {
        setNote({ kind: 'error', message: messageOf(error, 'No se pudo generar el borrador.') });
        setBusy(null);
      },
    );
  };

  return (
    <section
      aria-label="Contexto para la IA"
      className="mt-8 space-y-3 border-t border-zinc-800 pt-6"
    >
      <div>
        <h2 className="text-base font-semibold text-zinc-100">Contexto para la IA</h2>
        <p className="mt-1 text-sm text-zinc-400">
          Lo que Claude y Cursor deben saber de este proyecto en <strong>todas</strong> sus
          conversaciones: qué es, las tecnologías, los comandos, las convenciones y qué no tocar. Se
          carga en cada mensaje: cuanto más corto, menos cuota gasta.
        </p>
      </div>
      {loadError && (
        <p role="alert" className="text-sm text-red-300">
          {loadError}
        </p>
      )}
      <textarea
        value={text}
        onChange={(event) => setText(event.target.value)}
        disabled={saved === null || busy !== null}
        rows={12}
        spellCheck={false}
        aria-label="Contexto del proyecto"
        placeholder={
          '## Qué es\nUna tienda en línea…\n\n## Comandos\n- npm test\n\n## Cuidado con\n- No toques /legacy'
        }
        className="w-full rounded-xl bg-zinc-950 p-3 font-mono text-sm text-zinc-100 ring-1 ring-zinc-700 outline-none placeholder:text-zinc-600 focus:ring-sky-500 disabled:opacity-60"
      />
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={save}
          disabled={!changed || over || busy !== null}
          className="rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-medium text-emerald-950 disabled:opacity-50"
        >
          {busy === 'saving' ? 'Guardando…' : 'Guardar contexto'}
        </button>
        <button
          type="button"
          onClick={() => (text.trim() === '' ? propose() : setReplacing(true))}
          disabled={saved === null || busy !== null}
          title="Claude lee el proyecto y escribe un borrador"
          className="rounded-xl px-3 py-2.5 text-sm text-zinc-200 ring-1 ring-zinc-700 hover:text-white disabled:opacity-50"
        >
          {busy === 'proposing' ? 'Leyendo el proyecto…' : 'Generar con IA'}
        </button>
        <span
          className={`ml-auto text-xs tabular-nums ${over ? 'text-red-300' : 'text-zinc-500'}`}
          aria-label="Tamaño del contexto"
        >
          {text.length.toLocaleString('es')} / {AI_CONTEXT_MAX.toLocaleString('es')}
        </span>
      </div>
      {changed && !note && <p className="text-xs text-amber-300">Hay cambios sin guardar.</p>}
      {note && (
        <p
          role={note.kind === 'error' ? 'alert' : 'status'}
          className={`text-sm ${note.kind === 'error' ? 'text-red-300' : 'text-emerald-300'}`}
        >
          {note.message}
        </p>
      )}
      {replacing && (
        <ConfirmDialog
          title="¿Reemplazar lo que escribiste?"
          confirmLabel="Generar borrador"
          busyLabel="Generando…"
          busy={false}
          error={null}
          onConfirm={propose}
          onCancel={() => setReplacing(false)}
        >
          El borrador de Claude reemplaza el texto del cuadro. No se guarda hasta que pulses
          «Guardar contexto»: lo que ya está guardado sigue igual.
        </ConfirmDialog>
      )}
    </section>
  );
}
