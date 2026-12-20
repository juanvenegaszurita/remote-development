import { useEffect, useState } from 'react';
import {
  PROVIDER_LABELS,
  type Provider,
  type ProviderStatus,
  type SessionDto,
} from '@devpod/shared';
import { ApiError } from '../api.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { Icon } from './Icon.js';

/** Name shown for a conversation: its title, or a placeholder until its first message. */
export const conversationName = (session: SessionDto | undefined): string =>
  session?.title ?? 'Conversación nueva';

/** "hace 5 min", "ayer"…: when the conversation was last used. */
export function ago(iso: string, now = Date.now()): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return '';
  const minutes = Math.floor((now - then) / 60_000);
  if (minutes < 1) return 'ahora';
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `hace ${hours} h`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'ayer';
  if (days < 7) return `hace ${days} días`;
  return new Date(then).toLocaleDateString('es', { day: 'numeric', month: 'short' });
}

/** Which provider a conversation runs on, when it is not the default one. */
function ProviderTag({ provider }: { provider: Provider }) {
  return (
    <span
      className="shrink-0 rounded-full bg-zinc-800 px-1.5 text-xs text-zinc-300"
      title={`Esta conversación corre en ${PROVIDER_LABELS[provider]}`}
    >
      {PROVIDER_LABELS[provider]}
    </span>
  );
}

const errorText = (error: unknown, fallback: string) =>
  error instanceof ApiError ? error.message : fallback;

/**
 * The project's conversations, in a panel under the chat header: switch, start a new one,
 * rename or delete. Every conversation shares the project folder; their turns take turns.
 */
export function ConversationPicker(props: {
  sessions: SessionDto[];
  currentId: string | null;
  /** The shown conversation is still empty: "Nueva" would just open another empty one. */
  currentEmpty: boolean;
  onSelect: (sessionId: string) => void;
  /** `provider` only when it is not Claude, the default. */
  onCreate: (provider?: Provider) => Promise<void>;
  /** The other AI providers the pod can run right now (F22); Claude is always offered. */
  providers?: ProviderStatus[] | undefined;
  onRename: (sessionId: string, title: string) => Promise<void>;
  onRemove: (sessionId: string) => Promise<void>;
  onOpen: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [deleting, setDeleting] = useState<SessionDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = props.sessions.find((s) => s.id === props.currentId);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && editing === null && deleting === null) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, editing, deleting]);

  function toggle() {
    if (!open) props.onOpen();
    setOpen(!open);
    setEditing(null);
    setError(null);
  }

  /** The providers besides Claude that are installed and have their key. */
  const others = (props.providers ?? []).filter(
    (p) => p.id !== 'claude' && p.installed && p.configured,
  );

  async function create(provider?: Provider) {
    setBusy(true);
    setError(null);
    try {
      await props.onCreate(provider);
      setOpen(false);
    } catch (err) {
      setError(errorText(err, 'No se pudo crear la conversación.'));
    } finally {
      setBusy(false);
    }
  }

  async function saveName(sessionId: string) {
    const title = draft.trim();
    if (title === '') return;
    setBusy(true);
    setError(null);
    try {
      await props.onRename(sessionId, title);
      setEditing(null);
    } catch (err) {
      setError(errorText(err, 'No se pudo cambiar el nombre.'));
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelete(session: SessionDto) {
    setBusy(true);
    setError(null);
    try {
      await props.onRemove(session.id);
      setDeleting(null);
    } catch (err) {
      setError(errorText(err, 'No se pudo borrar la conversación.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="relative min-w-0 grow basis-28">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-haspopup="true"
        aria-label={`Conversaciones (actual: ${conversationName(current)})`}
        className="flex max-w-full min-w-0 items-center gap-1.5 rounded-lg px-2 py-1 text-sm text-zinc-200 hover:bg-zinc-900"
      >
        <Icon name="chat" className="size-4 shrink-0 text-zinc-500" />
        <span className="truncate">{conversationName(current)}</span>
        {current && current.provider !== 'claude' && <ProviderTag provider={current.provider} />}
        {props.sessions.length > 1 && (
          <span className="shrink-0 rounded-full bg-zinc-800 px-1.5 text-xs text-zinc-400 tabular-nums">
            {props.sessions.length}
          </span>
        )}
        <Icon
          name="chevron"
          className={`size-4 shrink-0 text-zinc-500 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open && (
        <>
          {/* Tapping outside closes it. */}
          <div className="fixed inset-0 z-20" aria-hidden="true" onClick={() => setOpen(false)} />
          <div
            role="dialog"
            aria-label="Conversaciones del proyecto"
            className="absolute top-full left-0 z-30 mt-1 flex max-h-[min(28rem,70vh)] w-[min(24rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-xl bg-zinc-900 shadow-xl ring-1 ring-zinc-700"
          >
            <button
              type="button"
              onClick={() => void create()}
              disabled={busy || props.currentEmpty}
              title={props.currentEmpty ? 'La conversación actual todavía está vacía' : undefined}
              className="flex min-h-11 items-center gap-2 border-b border-zinc-800 px-3 text-sm text-emerald-300 hover:bg-zinc-800 disabled:opacity-40 disabled:hover:bg-transparent"
            >
              <Icon name="plus" className="size-4" />
              Nueva conversación
            </button>
            {others.map((other) => (
              <button
                key={other.id}
                type="button"
                onClick={() => void create(other.id)}
                disabled={busy}
                className="flex min-h-11 items-center gap-2 border-b border-zinc-800 px-3 text-sm text-emerald-300 hover:bg-zinc-800 disabled:opacity-40 disabled:hover:bg-transparent"
              >
                <Icon name="plus" className="size-4" />
                Nueva conversación con {other.label}
              </button>
            ))}
            {error && (
              <p role="alert" className="border-b border-zinc-800 px-3 py-2 text-xs text-red-300">
                {error}
              </p>
            )}
            <ul className="min-h-0 flex-1 overflow-y-auto py-1">
              {props.sessions.length === 0 && (
                <li className="px-3 py-3 text-sm text-zinc-500">
                  Aún no hay conversaciones: escribe el primer mensaje.
                </li>
              )}
              {props.sessions.map((session) => {
                const active = session.id === props.currentId;
                const name = conversationName(session);
                if (editing === session.id) {
                  return (
                    <li key={session.id} className="px-2 py-1">
                      <form
                        className="flex items-center gap-1"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void saveName(session.id);
                        }}
                      >
                        <input
                          autoFocus
                          value={draft}
                          maxLength={120}
                          aria-label="Nombre de la conversación"
                          onChange={(event) => setDraft(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Escape') setEditing(null);
                          }}
                          className="min-h-10 min-w-0 flex-1 rounded-lg bg-zinc-950 px-2 text-base text-zinc-100 ring-1 ring-zinc-700 outline-none focus:ring-emerald-500 sm:text-sm"
                        />
                        <button
                          type="submit"
                          disabled={busy || draft.trim() === ''}
                          className="min-h-10 rounded-lg px-2 text-sm text-emerald-300 hover:bg-zinc-800 disabled:opacity-40"
                        >
                          Guardar
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditing(null)}
                          className="min-h-10 rounded-lg px-2 text-sm text-zinc-400 hover:bg-zinc-800"
                        >
                          Cancelar
                        </button>
                      </form>
                    </li>
                  );
                }
                return (
                  <li key={session.id} className="group flex items-center gap-1 pr-1">
                    <button
                      type="button"
                      aria-current={active ? 'true' : undefined}
                      onClick={() => {
                        props.onSelect(session.id);
                        setOpen(false);
                      }}
                      className={`flex min-h-12 min-w-0 flex-1 flex-col items-start justify-center px-3 py-1.5 text-left hover:bg-zinc-800 ${active ? 'bg-zinc-800/60' : ''}`}
                    >
                      <span className="flex w-full min-w-0 items-center gap-1.5">
                        {session.status === 'running' && (
                          <span
                            className="size-1.5 shrink-0 animate-pulse rounded-full bg-emerald-400"
                            title="Claude está trabajando"
                          />
                        )}
                        <span
                          className={`truncate text-sm ${active ? 'font-medium text-zinc-100' : 'text-zinc-300'}`}
                        >
                          {name}
                        </span>
                        {session.provider !== 'claude' && (
                          <ProviderTag provider={session.provider} />
                        )}
                      </span>
                      <span className="text-xs text-zinc-500">
                        {session.status === 'running'
                          ? 'Trabajando…'
                          : ago(session.lastTurnAt ?? session.createdAt)}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditing(session.id);
                        setDraft(session.title ?? '');
                        setError(null);
                      }}
                      aria-label={`Cambiar el nombre de ${name}`}
                      title="Cambiar el nombre"
                      className="grid size-10 shrink-0 place-items-center rounded-lg text-zinc-500 hover:bg-zinc-800 hover:text-zinc-100"
                    >
                      <Icon name="edit" className="size-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDeleting(session);
                        setError(null);
                      }}
                      aria-label={`Borrar ${name}`}
                      title="Borrar"
                      className="grid size-10 shrink-0 place-items-center rounded-lg text-zinc-500 hover:bg-zinc-800 hover:text-red-300"
                    >
                      <Icon name="trash" className="size-4" />
                    </button>
                  </li>
                );
              })}
            </ul>
            <p className="border-t border-zinc-800 px-3 py-2 text-xs text-zinc-500">
              Todas trabajan sobre la misma carpeta: si dos piden algo a la vez, Claude las atiende
              por turnos.
            </p>
          </div>
        </>
      )}

      {deleting && (
        <ConfirmDialog
          title={`¿Borrar «${conversationName(deleting)}»?`}
          confirmLabel="Borrar"
          busyLabel="Borrando…"
          busy={busy}
          error={error}
          onConfirm={() => void confirmDelete(deleting)}
          onCancel={() => {
            setDeleting(null);
            setError(null);
          }}
        >
          Se borran sus mensajes y capturas. Los cambios que Claude hizo en los archivos se quedan:
          los ves en Cambios.
        </ConfirmDialog>
      )}
    </div>
  );
}
