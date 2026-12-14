import { useState } from 'react';
import {
  projectDtoSchema,
  type ProjectDto,
  type WorkflowPhase,
  type WorkflowRunDto,
} from '@devpod/shared';
import { api, ApiError } from '../api.js';
import { LazyMarkdown } from '../chat/LazyMarkdown.js';
import { useArtifact, useWorkflows, workflowApi } from '../hooks/useWorkflow.js';
import { notifyProjectsChanged, openSession } from '../projectEvents.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { EmptyState } from './EmptyState.js';
import { Icon } from './Icon.js';

const errorText = (error: unknown, fallback: string) =>
  error instanceof ApiError ? error.message : fallback;

/**
 * Spec-Driven features of a project: the phase stepper, the file of the current phase and
 * Approve / Request changes. Mobile tab "Specs"; on desktop, next to the diff.
 */
export function SpecPanel({
  project,
  onOpenChat,
}: {
  project: ProjectDto;
  /** Shows the chat where the phases run (mobile: switches to the Chat tab). */
  onOpenChat?: () => void;
}) {
  if (project.status !== 'ready') {
    return (
      <EmptyState icon="spec" title="Specs">
        El flujo Spec-Driven se habilita cuando el proyecto está listo.
      </EmptyState>
    );
  }
  if (project.workflowMode !== 'spec') return <SwitchToSpec project={project} />;
  return <Features project={project} {...(onOpenChat ? { onOpenChat } : {})} />;
}

function SwitchToSpec({ project }: { project: ProjectDto }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function enable() {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/projects/${encodeURIComponent(project.id)}`, projectDtoSchema, {
        method: 'PATCH',
        body: { workflowMode: 'spec' },
      });
      notifyProjectsChanged();
    } catch (err) {
      setError(errorText(err, 'No se pudo cambiar el modo.'));
      setBusy(false);
    }
  }
  return (
    <EmptyState icon="spec" title="Proyecto de chat libre">
      <p>
        En modo Spec-Driven cada feature pasa por fases (especificación, plan, tareas,
        implementación) y apruebas cada una antes de seguir. Se instala Spec Kit en el proyecto la
        primera vez.
      </p>
      <button
        type="button"
        onClick={() => void enable()}
        disabled={busy}
        className="mt-4 rounded-xl bg-emerald-500 px-4 py-2 font-medium text-zinc-950 disabled:opacity-50"
      >
        {busy ? 'Cambiando…' : 'Usar Spec-Driven'}
      </button>
      {error && (
        <p role="alert" className="mt-2 text-red-300">
          {error}
        </p>
      )}
    </EmptyState>
  );
}

function Features({ project, onOpenChat }: { project: ProjectDto; onOpenChat?: () => void }) {
  const { state, reload, apply } = useWorkflows(project.id);
  if (state.status === 'loading') {
    return (
      <p role="status" className="p-6 text-sm text-zinc-500">
        Cargando features…
      </p>
    );
  }
  if (state.status === 'error') {
    return (
      <EmptyState icon="spec" title="No se pudieron leer las features">
        {state.message}
        <button type="button" onClick={reload} className="mt-2 block text-emerald-400">
          Reintentar
        </button>
      </EmptyState>
    );
  }
  const active = state.runs.find((r) => r.status !== 'approved');
  const done = state.runs.filter((r) => r.status === 'approved');
  if (active) {
    return (
      <Feature
        key={active.id}
        run={active}
        onChange={apply}
        onRemoved={reload}
        {...(onOpenChat ? { onOpenChat } : {})}
      />
    );
  }
  return (
    <div className="h-full overflow-y-auto">
      <NewFeature projectId={project.id} onStarted={apply} />
      {done.length > 0 && (
        <section aria-label="Features terminadas" className="border-t border-zinc-800 px-4 py-4">
          <h3 className="mb-2 text-xs font-medium tracking-wide text-zinc-500 uppercase">
            Terminadas
          </h3>
          <ul className="flex flex-col gap-2">
            {done.map((run) => (
              <li key={run.id} className="flex items-center gap-2 text-sm text-zinc-300">
                <Icon name="check" className="size-4 shrink-0 text-emerald-400" />
                <span className="truncate">{run.featureName}</span>
                {run.branch && (
                  <span className="ml-auto shrink-0 font-mono text-xs text-zinc-500">
                    {run.branch}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function NewFeature({
  projectId,
  onStarted,
}: {
  projectId: string;
  onStarted: (run: WorkflowRunDto) => void;
}) {
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function start() {
    setBusy(true);
    setError(null);
    try {
      onStarted(await workflowApi.start(projectId, description));
    } catch (err) {
      setError(errorText(err, 'No se pudo iniciar la feature.'));
      setBusy(false);
    }
  }
  return (
    <form
      className="flex flex-col gap-3 p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void start();
      }}
    >
      <h2 className="font-semibold">Nueva feature</h2>
      <p className="text-sm text-zinc-500">
        Describe qué quieres construir y por qué. Claude escribe la especificación y te la muestra
        para aprobarla antes de seguir.
      </p>
      <label htmlFor="feature-description" className="sr-only">
        Descripción de la feature
      </label>
      <textarea
        id="feature-description"
        value={description}
        onChange={(event) => setDescription(event.target.value)}
        rows={5}
        placeholder="Ej.: Un endpoint /health que diga si la base de datos responde…"
        className="rounded-xl bg-zinc-900 px-3 py-2 text-base text-zinc-100 ring-1 ring-zinc-800 placeholder:text-zinc-600 focus:ring-emerald-500 focus:outline-none"
      />
      {error && (
        <p role="alert" className="text-sm text-red-300">
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={busy || description.trim().length < 10}
        className="rounded-xl bg-emerald-500 px-4 py-3 font-medium text-zinc-950 disabled:opacity-40"
      >
        {busy ? 'Iniciando…' : 'Iniciar feature'}
      </button>
    </form>
  );
}

type PhaseView = 'passed' | 'current' | 'next';

function PhaseStepper({
  run,
  selected,
  onSelect,
}: {
  run: WorkflowRunDto;
  selected: string;
  onSelect: (phase: WorkflowPhase) => void;
}) {
  const currentIndex = run.phases.findIndex((p) => p.id === run.phase);
  return (
    <nav aria-label="Fases" className="overflow-x-auto border-b border-zinc-800">
      <ol className="flex min-w-max gap-1 px-3 py-2">
        {run.phases.map((phase, index) => {
          const view: PhaseView =
            run.status === 'approved' || run.passed.includes(phase.id)
              ? 'passed'
              : index === currentIndex
                ? 'current'
                : 'next';
          const canOpen = phase.artifact !== null && view !== 'next';
          return (
            <li key={phase.id}>
              <button
                type="button"
                disabled={!canOpen}
                aria-current={view === 'current' ? 'step' : undefined}
                onClick={() => onSelect(phase)}
                className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs whitespace-nowrap ${
                  selected === phase.id ? 'bg-zinc-800' : ''
                } ${
                  view === 'current'
                    ? 'font-medium text-zinc-100 ring-1 ring-emerald-500/50'
                    : view === 'passed'
                      ? 'text-zinc-300'
                      : 'text-zinc-600'
                }`}
              >
                {view === 'passed' ? (
                  <Icon name="check" className="size-3.5 text-emerald-400" />
                ) : (
                  <span className="font-mono text-[10px] text-zinc-500">{index + 1}</span>
                )}
                {phase.name}
                {phase.optional && view === 'next' && (
                  <span className="text-[10px] text-zinc-600">(opcional)</span>
                )}
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

const statusText: Record<WorkflowRunDto['status'], string> = {
  pending: 'Lista para ejecutar',
  running: 'Claude está trabajando',
  awaiting_approval: 'Esperando tu aprobación',
  failed: 'Falló',
  approved: 'Terminada',
};

function Feature({
  run,
  onChange,
  onRemoved,
  onOpenChat,
}: {
  run: WorkflowRunDto;
  onChange: (run: WorkflowRunDto) => void;
  onRemoved: () => void;
  onOpenChat?: () => void;
}) {
  const phase = run.phases.find((p) => p.id === run.phase);
  const [viewing, setViewing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revising, setRevising] = useState(false);
  const [comments, setComments] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);

  // The file shown: one you opened from the stepper, or the current phase's.
  const shown = viewing ?? (phase?.artifact ? run.phase : null);

  async function act(action: () => Promise<WorkflowRunDto>) {
    setBusy(true);
    setError(null);
    try {
      const next = await action();
      onChange(next);
      setViewing(null);
      setRevising(false);
      setComments('');
    } catch (err) {
      setError(errorText(err, 'No se pudo completar la acción.'));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await workflowApi.remove(run.id);
      setConfirmRemove(false);
      onRemoved();
    } catch (err) {
      setError(errorText(err, 'No se pudo descartar la feature.'));
      setBusy(false);
    }
  }

  function showChat() {
    if (run.sessionId !== null) openSession(run.projectId, run.sessionId);
    onOpenChat?.();
  }

  const running = run.status === 'running';
  const pendingTasks = run.tasks?.filter((t) => !t.done).length ?? 0;
  const taskPhase = phase?.tasks != null;

  return (
    <section aria-label="Feature" className="flex h-full min-h-0 flex-col">
      <div className="border-b border-zinc-800 px-4 py-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="truncate font-semibold" title={run.description}>
              {run.featureName}
            </h2>
            {run.branch && (
              <p className="flex items-center gap-1 font-mono text-xs text-zinc-500">
                <Icon name="branch" className="size-3.5" />
                {run.branch}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => setConfirmRemove(true)}
            disabled={running || busy}
            className="shrink-0 rounded-lg px-2 py-1 text-xs text-zinc-500 hover:bg-zinc-900 hover:text-zinc-200 disabled:opacity-40"
          >
            Descartar
          </button>
        </div>
      </div>

      <PhaseStepper run={run} selected={shown ?? ''} onSelect={(p) => setViewing(p.id)} />

      <div className="flex flex-col gap-2 border-b border-zinc-800 px-4 py-3">
        <p className="flex items-center gap-2 text-sm" role="status">
          <span
            className={`size-2 shrink-0 rounded-full ${
              running
                ? 'animate-pulse bg-amber-400'
                : run.status === 'failed'
                  ? 'bg-red-400'
                  : run.status === 'awaiting_approval'
                    ? 'bg-sky-400'
                    : 'bg-zinc-500'
            }`}
            aria-hidden="true"
          />
          <span className="font-medium text-zinc-100">{phase?.name ?? run.phase}</span>
          <span className="text-zinc-400">
            · {statusText[run.status]}
            {running && run.currentTask ? ` en ${run.currentTask}` : ''}
          </span>
        </p>
        {run.error && run.status === 'failed' && (
          <p className="text-sm text-red-300">{run.error}</p>
        )}
        {(running || run.sessionId !== null) && (
          <button
            type="button"
            onClick={showChat}
            className="self-start text-sm text-emerald-400 hover:underline"
          >
            Ver en el chat
          </button>
        )}
        {error && (
          <p role="alert" className="text-sm text-red-300">
            {error}
          </p>
        )}

        {!running && !revising && (
          <div className="flex flex-wrap gap-2">
            {run.status === 'awaiting_approval' && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void act(() => workflowApi.approve(run.id))}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-sm font-medium text-zinc-950 disabled:opacity-50"
              >
                <Icon name="check" className="size-4" />
                Aprobar
              </button>
            )}
            {(run.status === 'pending' || run.status === 'failed') && !taskPhase && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void act(() => workflowApi.run(run.id))}
                className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-900 disabled:opacity-50"
              >
                <Icon name="play" className="size-4" />
                {run.status === 'failed' ? 'Reintentar' : 'Ejecutar'}
              </button>
            )}
            {taskPhase && pendingTasks > 0 && run.status !== 'approved' && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void act(() => workflowApi.run(run.id))}
                className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-900 disabled:opacity-50"
              >
                <Icon name="play" className="size-4" />
                Ejecutar {pendingTasks === 1 ? 'la tarea pendiente' : `${pendingTasks} tareas`}
              </button>
            )}
            {taskPhase && run.tasks === null && run.status !== 'approved' && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void act(() => workflowApi.run(run.id))}
                className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-900 disabled:opacity-50"
              >
                <Icon name="play" className="size-4" />
                Ejecutar
              </button>
            )}
            {(run.status === 'awaiting_approval' || run.status === 'failed') && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setRevising(true)}
                className="rounded-xl px-4 py-2 text-sm text-zinc-300 ring-1 ring-zinc-700 hover:bg-zinc-900 disabled:opacity-50"
              >
                Pedir cambios
              </button>
            )}
            {phase?.optional && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void act(() => workflowApi.approve(run.id, true))}
                className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm text-zinc-400 hover:bg-zinc-900 disabled:opacity-50"
              >
                <Icon name="skip" className="size-4" />
                Omitir
              </button>
            )}
          </div>
        )}

        {revising && (
          <form
            className="flex flex-col gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void act(() => workflowApi.revise(run.id, comments));
            }}
          >
            <label htmlFor="revise-comments" className="text-sm text-zinc-400">
              ¿Qué hay que cambiar en {phase?.name.toLowerCase() ?? 'esta fase'}?
            </label>
            <textarea
              id="revise-comments"
              value={comments}
              onChange={(event) => setComments(event.target.value)}
              rows={4}
              autoFocus
              className="rounded-xl bg-zinc-900 px-3 py-2 text-base text-zinc-100 ring-1 ring-zinc-800 focus:ring-emerald-500 focus:outline-none"
            />
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={busy || comments.trim() === ''}
                className="rounded-xl bg-emerald-500 px-4 py-2 text-sm font-medium text-zinc-950 disabled:opacity-40"
              >
                Enviar a Claude
              </button>
              <button
                type="button"
                onClick={() => setRevising(false)}
                className="rounded-xl px-4 py-2 text-sm text-zinc-400 hover:bg-zinc-900"
              >
                Cancelar
              </button>
            </div>
          </form>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {taskPhase && run.tasks && run.tasks.length > 0 && viewing === null && (
          <TaskList
            run={run}
            busy={busy || running}
            onRun={(id) => void act(() => workflowApi.run(run.id, id))}
          />
        )}
        {shown !== null &&
          !(taskPhase && viewing === null && run.tasks && run.tasks.length > 0) && (
            <SpecViewer run={run} phase={shown} />
          )}
        {shown === null && !taskPhase && (
          <p className="p-4 text-sm text-zinc-500">
            Esta fase no produce un archivo: su resultado está en el chat.
          </p>
        )}
      </div>

      {confirmRemove && (
        <ConfirmDialog
          title="¿Descartar esta feature?"
          confirmLabel="Descartar"
          busyLabel="Descartando…"
          busy={busy}
          error={error}
          onConfirm={() => void remove()}
          onCancel={() => setConfirmRemove(false)}
        >
          El stepper vuelve a empezar. Los archivos y commits que ya hizo Claude se quedan en el
          proyecto (revísalos en Cambios).
        </ConfirmDialog>
      )}
    </section>
  );
}

function TaskList({
  run,
  busy,
  onRun,
}: {
  run: WorkflowRunDto;
  busy: boolean;
  onRun: (taskId: string) => void;
}) {
  return (
    <ul aria-label="Tareas" className="divide-y divide-zinc-900">
      {(run.tasks ?? []).map((task) => (
        <li key={task.id} className="flex items-start gap-3 px-4 py-2.5">
          <span
            className={`mt-0.5 grid size-5 shrink-0 place-items-center rounded-md ring-1 ${
              task.done ? 'bg-emerald-500/15 text-emerald-400 ring-emerald-500/40' : 'ring-zinc-700'
            }`}
            aria-label={task.done ? 'Hecha' : 'Pendiente'}
          >
            {task.done && <Icon name="check" className="size-3.5" />}
          </span>
          <div className="min-w-0 flex-1">
            <p className={`text-sm break-words ${task.done ? 'text-zinc-500' : 'text-zinc-200'}`}>
              <span className="mr-1.5 font-mono text-xs text-zinc-500">{task.id}</span>
              {task.text}
            </p>
            {run.currentTask === task.id && (
              <p className="text-xs text-amber-300">Claude está en esta tarea…</p>
            )}
          </div>
          {!task.done && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onRun(task.id)}
              aria-label={`Ejecutar ${task.id}`}
              className="grid size-8 shrink-0 place-items-center rounded-lg text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100 disabled:opacity-30"
            >
              <Icon name="play" className="size-4" />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** The Markdown file of a phase, read from the project. */
function SpecViewer({ run, phase }: { run: WorkflowRunDto; phase: string }) {
  const state = useArtifact(run.id, phase, run.updatedAt);
  if (state.status === 'loading') {
    return (
      <p role="status" className="p-4 text-sm text-zinc-500">
        Cargando archivo…
      </p>
    );
  }
  if (state.status === 'missing') {
    return (
      <p className="p-4 text-sm text-zinc-500">
        {run.status === 'running' ? 'Claude todavía está escribiendo este archivo.' : state.message}
      </p>
    );
  }
  return (
    <article aria-label={state.artifact.path} className="px-4 py-3">
      <p className="mb-2 font-mono text-xs text-zinc-500">{state.artifact.path}</p>
      <LazyMarkdown text={state.artifact.content} />
      {state.artifact.truncated && (
        <p className="mt-3 text-xs text-amber-300">
          El archivo es largo: se muestran los primeros 512 KB.
        </p>
      )}
    </article>
  );
}
