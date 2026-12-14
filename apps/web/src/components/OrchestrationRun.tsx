import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import {
  orchestrationRunSchema,
  withStepStatus,
  type OrchestrationRun,
  type ProjectDto,
} from '@devpod/shared';
import { z } from 'zod';
import { api, ApiError } from '../api.js';
import { openSession } from '../projectEvents.js';
import { Icon } from './Icon.js';
import { MermaidDiagram } from './MermaidDiagram.js';
import { inputClass } from './NewProjectForm.js';
import { useOrchestrations } from './OrchestrationsPanel.js';

export const RUN_POLL_MS = 2000;

const runStatusLabel: Record<OrchestrationRun['status'], string> = {
  running: 'Corriendo',
  completed: 'Terminada',
  failed: 'Falló',
  stopped: 'Detenida',
};

const runsUrl = (projectId: string) =>
  `/api/projects/${encodeURIComponent(projectId)}/orchestration-runs`;

/**
 * The orchestration run of the conversation shown, if it is one. Asked again every 2 s
 * while it runs, and whenever `tick` changes (a turn started or ended).
 */
export function useSessionRun(projectId: string, sessionId: string | null, tick: unknown) {
  const [run, setRun] = useState<OrchestrationRun | null>(null);
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    if (sessionId === null) return;
    const controller = new AbortController();
    api(runsUrl(projectId), z.array(orchestrationRunSchema), { signal: controller.signal }).then(
      (runs) => setRun(runs.find((r) => r.sessionId === sessionId) ?? null),
      () => undefined,
    );
    return () => controller.abort();
  }, [projectId, sessionId, tick, version]);

  const shown = run !== null && run.sessionId === sessionId ? run : null;
  const running = shown?.status === 'running';
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(reload, RUN_POLL_MS);
    return () => clearInterval(timer);
  }, [running, reload]);

  return { run: shown, reload };
}

/** Above the chat of an orchestration: where it goes, its diagram colored by step state. */
export function OrchestrationBanner({
  run,
  onChanged,
}: {
  run: OrchestrationRun;
  onChanged: () => void;
}) {
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const done = run.steps.filter((s) => s.status === 'completed').length;
  const current = run.steps.find((s) => s.status === 'running');

  async function stop() {
    setStopping(true);
    setError(null);
    try {
      await api(
        `/api/orchestration-runs/${encodeURIComponent(run.id)}/stop`,
        orchestrationRunSchema,
        { method: 'POST' },
      );
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo detener.');
    } finally {
      setStopping(false);
    }
  }

  return (
    <details
      open={run.status === 'running'}
      className="group border-b border-zinc-800 bg-zinc-900/40"
      aria-label={`Orquestación ${run.name}`}
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-2 text-xs select-none">
        <Icon name="flow" className="size-4 shrink-0 text-zinc-500" />
        <span className="min-w-0 flex-1 truncate">
          <span className="text-zinc-200">{run.name}</span>
          <span className="text-zinc-500">
            {' · '}
            {run.status === 'running' && current
              ? `paso ${run.steps.indexOf(current) + 1} de ${run.steps.length} · ${current.agent}`
              : `${done} de ${run.steps.length} pasos`}
          </span>
        </span>
        <span
          className={`shrink-0 rounded-full px-2 py-0.5 ${
            run.status === 'running'
              ? 'bg-amber-500/15 text-amber-300'
              : run.status === 'completed'
                ? 'bg-emerald-500/15 text-emerald-300'
                : run.status === 'failed'
                  ? 'bg-red-500/15 text-red-300'
                  : 'bg-zinc-800 text-zinc-400'
          }`}
        >
          {runStatusLabel[run.status]}
        </span>
        <Icon
          name="chevron"
          className="size-4 shrink-0 text-zinc-500 transition-transform group-open:rotate-180"
        />
      </summary>
      <div className="max-h-[45vh] space-y-2 overflow-y-auto px-4 pb-3">
        <MermaidDiagram
          source={withStepStatus(run.source, run.steps)}
          label={`Diagrama de ${run.name} con el estado de cada paso`}
        />
        <ol className="space-y-0.5 text-xs text-zinc-400">
          {run.steps.map((step, i) => (
            <li key={step.id}>
              {i + 1}. <span className="font-mono text-zinc-300">{step.agent}</span>
              {step.instruction ? ` · ${step.instruction}` : ''} —{' '}
              {
                {
                  pending: 'pendiente',
                  running: 'trabajando…',
                  completed: 'listo',
                  failed: 'falló',
                  stopped: 'detenido',
                }[step.status]
              }
            </li>
          ))}
        </ol>
        {run.error && <p className="text-xs text-red-300">{run.error}</p>}
        {error && (
          <p role="alert" className="text-xs text-red-300">
            {error}
          </p>
        )}
        {run.status === 'running' && (
          <button
            type="button"
            onClick={() => void stop()}
            disabled={stopping}
            className="rounded-lg px-3 py-1.5 text-xs text-red-300 ring-1 ring-red-500/30 hover:bg-red-500/10 disabled:opacity-50"
          >
            {stopping ? 'Deteniendo…' : 'Detener la orquestación'}
          </button>
        )}
      </div>
    </details>
  );
}

/** Starts an orchestration in the project; its conversation is opened. */
export function OrchestrateButton({ project }: { project: ProjectDto }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Orquestar agentes"
        title="Orquestar agentes"
        className="flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
      >
        <Icon name="flow" className="size-4" />
        <span className="hidden sm:inline">Orquestar</span>
      </button>
      {open && <OrchestrateDialog project={project} onClose={() => setOpen(false)} />}
    </>
  );
}

function OrchestrateDialog({ project, onClose }: { project: ProjectDto; onClose: () => void }) {
  const id = useId();
  const { state } = useOrchestrations();
  const [chosen, setChosen] = useState<string | null>(null);
  const [task, setTask] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const list = state.status === 'ready' ? state.orchestrations : [];
  const selected = list.find((o) => o.id === chosen) ?? list[0];

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  async function start(event: FormEvent) {
    event.preventDefault();
    if (!selected) return;
    if (task.trim() === '') {
      setError('Describe la tarea.');
      return;
    }
    setBusy(true);
    setError(null);
    setProblems([]);
    try {
      const run = await api(
        `/api/projects/${encodeURIComponent(project.id)}/orchestrations/${encodeURIComponent(selected.id)}/run`,
        orchestrationRunSchema,
        { method: 'POST', body: { task } },
      );
      if (run.sessionId !== null) openSession(project.id, run.sessionId);
      onClose();
    } catch (err) {
      if (err instanceof ApiError) {
        const body = err.body as { errors?: unknown } | undefined;
        if (Array.isArray(body?.errors)) setProblems(body.errors.map(String));
        setError(err.message);
      } else setError('No se pudo iniciar la orquestación.');
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 sm:items-center sm:p-4"
      onClick={() => !busy && onClose()}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        onSubmit={(e) => void start(e)}
        onClick={(event) => event.stopPropagation()}
        className="pb-safe flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl bg-zinc-900 ring-1 ring-zinc-700 sm:rounded-2xl"
      >
        <h2 id={`${id}-title`} className="border-b border-zinc-800 px-5 py-4 font-semibold">
          Orquestar en {project.name}
        </h2>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {state.status === 'loading' && <div className="h-20" aria-busy="true" />}
          {state.status === 'error' && <p className="text-sm text-red-300">{state.message}</p>}
          {state.status === 'ready' && list.length === 0 && (
            <p className="text-sm text-zinc-400">
              No hay orquestaciones.{' '}
              <a href="#/agents/orchestrations" className="text-emerald-400" onClick={onClose}>
                Crea una
              </a>{' '}
              con tus agentes.
            </p>
          )}
          {list.length > 0 && (
            <>
              <fieldset>
                <legend className="mb-1.5 text-sm text-zinc-300">Orquestación</legend>
                <div className="space-y-1.5">
                  {list.map((o) => (
                    <label
                      key={o.id}
                      className="flex cursor-pointer gap-3 rounded-xl bg-zinc-950 p-3 ring-1 ring-zinc-800 has-checked:ring-2 has-checked:ring-emerald-500"
                    >
                      <input
                        type="radio"
                        name={`${id}-orchestration`}
                        checked={selected?.id === o.id}
                        onChange={() => setChosen(o.id)}
                        className="mt-1 accent-emerald-500"
                      />
                      <span className="min-w-0">
                        <span className="block text-sm font-medium">{o.name}</span>
                        {o.description && (
                          <span className="block text-xs text-zinc-500">{o.description}</span>
                        )}
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
              {selected && (
                <MermaidDiagram source={selected.source} label={`Diagrama de ${selected.name}`} />
              )}
              <div>
                <label htmlFor={`${id}-task`} className="mb-1.5 block text-sm text-zinc-300">
                  Tarea
                </label>
                <textarea
                  id={`${id}-task`}
                  value={task}
                  rows={4}
                  onChange={(e) => setTask(e.target.value)}
                  placeholder="Agrega login con Google en la web y la API"
                  className={inputClass}
                />
                <p className="mt-1.5 text-xs text-zinc-500">
                  Cada paso corre como su agente en una conversación nueva del proyecto y recibe la
                  tarea y lo que entregaron los pasos anteriores.
                </p>
              </div>
            </>
          )}
          {error && (
            <div role="alert" className="text-sm text-red-300">
              <p>{error}</p>
              {problems.length > 0 && (
                <ul className="mt-1 list-inside list-disc">
                  {problems.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t border-zinc-800 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="rounded-xl px-4 py-2.5 text-sm text-zinc-300 hover:bg-zinc-800"
          >
            Cancelar
          </button>
          <button
            type="submit"
            disabled={busy || !selected}
            className="rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-medium text-emerald-950 disabled:opacity-50"
          >
            {busy ? 'Iniciando…' : 'Iniciar'}
          </button>
        </div>
      </form>
    </div>
  );
}
