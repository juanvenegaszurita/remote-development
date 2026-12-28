import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { ProjectDto, ProviderStatus } from '@devpod/shared';
import { ApiError } from '../api.js';
import { ChatStream } from '../chat/ChatStream.js';
import { Composer } from '../chat/Composer.js';
import { useProjectSession } from '../hooks/useProjectSession.js';
import { useSession } from '../hooks/useSession.js';
import { ConversationPicker } from './ConversationPicker.js';
import { OrchestrateButton, OrchestrationBanner, useSessionRun } from './OrchestrationRun.js';
import { EmptyState } from './EmptyState.js';

export function ChatPanel({
  project,
  onRemoveFailed,
  actions,
  providers,
}: {
  project: ProjectDto;
  /** Deletes the failed project; the layout then opens the form again. */
  onRemoveFailed: (id: string) => Promise<void>;
  /** Buttons of the column, at the end of the chat's bar (desktop). */
  actions?: ReactNode;
  /** The AI providers of the pod (F22): a conversation can start on another one. */
  providers?: ProviderStatus[] | undefined;
}) {
  const ready = project.status === 'ready';
  if (project.status === 'error') {
    return <FailedProject project={project} onRemove={onRemoveFailed} />;
  }
  if (!ready) {
    return (
      <EmptyState
        icon="chat"
        title={
          project.status === 'creating' ? 'Preparando el proyecto' : 'El proyecto no está listo'
        }
      >
        {project.statusDetail ?? 'El chat se habilita cuando termina de clonarse.'}
      </EmptyState>
    );
  }
  return <Chat project={project} actions={actions} providers={providers} />;
}

function FailedProject({
  project,
  onRemove,
}: {
  project: ProjectDto;
  onRemove: (id: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await onRemove(project.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo eliminar el proyecto.');
      setBusy(false);
    }
  }
  return (
    <EmptyState icon="chat" title="No se pudo crear el proyecto">
      <p className="break-words">{project.statusDetail ?? 'El clonado falló.'}</p>
      <p className="mt-3">
        Elimínalo para liberar el nombre y volver a crearlo. Se borran su token y lo que se alcanzó
        a clonar en el servidor; el repo de GitHub no se toca.
      </p>
      <button
        type="button"
        onClick={() => void remove()}
        disabled={busy}
        className="mt-4 rounded-xl bg-red-500/15 px-4 py-2 font-medium text-red-300 ring-1 ring-red-500/30 disabled:opacity-50"
      >
        {busy ? 'Eliminando…' : 'Eliminar y volver a intentar'}
      </button>
      {error && (
        <p role="alert" className="mt-2 text-red-300">
          {error}
        </p>
      )}
    </EmptyState>
  );
}

function Chat({
  project,
  actions,
  providers,
}: {
  project: ProjectDto;
  actions: ReactNode;
  providers: ProviderStatus[] | undefined;
}) {
  const conversation = useProjectSession(project.id, true);
  const sessionId = conversation.state.status === 'ready' ? conversation.state.sessionId : null;
  const { state, connection, send, stop, dismissError } = useSession(sessionId);
  const [creating, setCreating] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const running = state.runningTurnId !== null;
  const queuedCount = Object.keys(state.queued).length;
  const { reloadList } = conversation;
  const orchestration = useSessionRun(project.id, sessionId, state.runningTurnId);

  // A turn starting or ending changes the list: titles, activity, who is working.
  useEffect(() => {
    if (sessionId !== null) void reloadList();
  }, [sessionId, state.runningTurnId, reloadList]);

  async function newSession(reuse = false): Promise<boolean> {
    setCreating(true);
    setLocalError(null);
    try {
      await (reuse ? conversation.ensure() : conversation.create());
      return true;
    } catch (error) {
      setLocalError(
        error instanceof ApiError ? error.message : 'No se pudo crear la conversación.',
      );
      return false;
    } finally {
      setCreating(false);
    }
  }

  async function onSend(text: string) {
    // The first message of a project opens its conversation; useSession sends it once connected.
    if (sessionId === null && !(await newSession(true))) return;
    send(text);
  }

  if (conversation.state.status === 'error') {
    return (
      <EmptyState icon="chat" title="No se pudo abrir el chat">
        {conversation.state.message}
      </EmptyState>
    );
  }

  const error = localError ?? state.error;
  const empty = state.messages.length === 0 && state.live === null;

  return (
    <section aria-label="Chat" className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-zinc-800 px-2 py-1.5 lg:px-3">
        <ConversationPicker
          sessions={conversation.sessions}
          currentId={sessionId}
          currentEmpty={sessionId === null || (empty && !running)}
          onSelect={conversation.select}
          providers={providers}
          onCreate={async (provider) => {
            await conversation.create(provider);
          }}
          onRename={conversation.rename}
          onRemove={conversation.remove}
          onOpen={() => void reloadList()}
        />
        <OrchestrateButton project={project} />
        <span
          className="flex min-w-6 shrink-[999] items-center gap-1.5 px-2 text-xs text-zinc-500"
          title={
            sessionId === null
              ? 'Conversación nueva'
              : connection === 'open'
                ? 'Conectado'
                : connection === 'reconnecting'
                  ? 'Reconectando…'
                  : 'Conectando…'
          }
        >
          {sessionId === null ? null : connection === 'open' ? (
            <>
              <span className="size-1.5 shrink-0 rounded-full bg-emerald-400" aria-hidden="true" />
              <span className="hidden truncate sm:inline">Conectado</span>
            </>
          ) : (
            <>
              <span
                className="size-1.5 shrink-0 animate-pulse rounded-full bg-amber-400"
                aria-hidden="true"
              />
              <span className="truncate">
                {connection === 'reconnecting' ? 'Reconectando…' : 'Conectando…'}
              </span>
            </>
          )}
        </span>
        {actions}
      </div>

      {orchestration.run && (
        <OrchestrationBanner run={orchestration.run} onChanged={orchestration.reload} />
      )}

      <div className="min-h-0 flex-1">
        {conversation.state.status === 'loading' ? null : empty && !running ? (
          <EmptyState icon="chat" title="Aún no hay mensajes">
            Pídele a Claude algo sobre <span className="text-zinc-300">{project.name}</span>.
          </EmptyState>
        ) : (
          <ChatStream
            messages={state.messages}
            liveText={state.live?.text ?? null}
            running={running}
            queuedCount={queuedCount}
          />
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="mx-3 mb-1 flex items-start justify-between gap-3 rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-300 ring-1 ring-red-500/30"
        >
          {error}
          <button
            type="button"
            onClick={() => {
              setLocalError(null);
              dismissError();
            }}
            className="shrink-0 text-red-200 underline"
          >
            Cerrar
          </button>
        </div>
      )}

      <Composer
        draftKey={`${project.id}:${sessionId ?? 'new'}`}
        disabled={creating || conversation.state.status !== 'ready'}
        running={running}
        onSend={(text) => void onSend(text)}
        onStop={stop}
      />
    </section>
  );
}
