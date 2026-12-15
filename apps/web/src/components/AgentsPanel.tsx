import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import {
  AGENT_MODELS,
  agentDtoSchema,
  agentInputSchema,
  type AgentDto,
  type AgentModel,
} from '@devpod/shared';
import { z } from 'zod';
import { api, ApiError } from '../api.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { EmptyState } from './EmptyState.js';
import { Icon } from './Icon.js';
import { Field, inputClass } from './NewProjectForm.js';

export const modelLabels: Record<AgentModel, string> = {
  inherit: 'El de la conversación',
  sonnet: 'Sonnet',
  opus: 'Opus',
  haiku: 'Haiku',
};

export type AgentsState =
  | { status: 'loading' }
  | { status: 'ready'; agents: AgentDto[] }
  | { status: 'error'; message: string };

/** The global agents (F10-01). */
export function useAgents() {
  const [state, setState] = useState<AgentsState>({ status: 'loading' });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api('/api/agents', z.array(agentDtoSchema), { signal: controller.signal }).then(
      (agents) => setState({ status: 'ready', agents }),
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setState({
          status: 'error',
          message: error instanceof ApiError ? error.message : 'No se pudieron cargar los agentes.',
        });
      },
    );
    return () => controller.abort();
  }, [version]);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return { state, reload };
}

/** "Read, Grep" → ['Read', 'Grep']; empty → null (every tool). */
export function parseTools(text: string): string[] | null {
  const tools = text
    .split(/[\s,]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  return tools.length === 0 ? null : tools;
}

/** List and editor of the global agents. */
/** readOnly: members use them but only admins change them (F11-02). */
export function AgentsPanel({ readOnly = false }: { readOnly?: boolean } = {}) {
  const { state, reload } = useAgents();
  /** null: the list; 'new': a new agent; else the agent being edited. */
  const [editing, setEditing] = useState<AgentDto | 'new' | null>(null);

  if (editing !== null) {
    return (
      <AgentForm
        agent={editing === 'new' ? null : editing}
        onDone={() => {
          setEditing(null);
          reload();
        }}
      />
    );
  }
  if (state.status === 'loading') return <div className="h-full" aria-busy="true" />;
  if (state.status === 'error') {
    return (
      <EmptyState icon="agent" title="No se pudieron cargar los agentes">
        {state.message}
      </EmptyState>
    );
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-prose text-sm text-zinc-500">
          Están disponibles en todos los proyectos: Claude les delega trabajo cuando la descripción
          encaja, o cuando se lo pides en el chat («usa el agente reviewer para…»). También son los
          pasos de las orquestaciones.
        </p>
        {readOnly ? (
          <p className="shrink-0 text-xs text-zinc-500">Solo un administrador los cambia.</p>
        ) : (
          <button
            type="button"
            onClick={() => setEditing('new')}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-medium text-emerald-950"
          >
            <Icon name="plus" className="size-4" />
            Nuevo agente
          </button>
        )}
      </div>
      {state.agents.length === 0 ? (
        <EmptyState icon="agent" title="Aún no hay agentes">
          Crea uno, por ejemplo un revisor de código o un escritor de tests.
        </EmptyState>
      ) : (
        <ul className="divide-y divide-zinc-800 rounded-xl ring-1 ring-zinc-800">
          {state.agents.map((agent) => (
            <li key={agent.id}>
              {readOnly ? (
                <div className="flex w-full flex-col items-start gap-0.5 px-4 py-3 text-left">
                  <span className="flex w-full items-center gap-2">
                    <span className="font-mono text-sm text-zinc-100">{agent.name}</span>
                    <span className="ml-auto shrink-0 text-xs text-zinc-500">
                      {modelLabels[agent.model]}
                    </span>
                  </span>
                  <span className="line-clamp-2 text-sm text-zinc-400">{agent.description}</span>
                  <span className="text-xs text-zinc-600">
                    {agent.tools === null
                      ? 'Todas las herramientas'
                      : `Herramientas: ${agent.tools.join(', ')}`}
                  </span>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setEditing(agent)}
                  className="flex w-full flex-col items-start gap-0.5 px-4 py-3 text-left hover:bg-zinc-900"
                >
                  <span className="flex w-full items-center gap-2">
                    <span className="font-mono text-sm text-zinc-100">{agent.name}</span>
                    <span className="ml-auto shrink-0 text-xs text-zinc-500">
                      {modelLabels[agent.model]}
                    </span>
                  </span>
                  <span className="line-clamp-2 text-sm text-zinc-400">{agent.description}</span>
                  <span className="text-xs text-zinc-600">
                    {agent.tools === null
                      ? 'Todas las herramientas'
                      : `Herramientas: ${agent.tools.join(', ')}`}
                  </span>
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type Errors = Partial<Record<'name' | 'description' | 'prompt' | 'tools' | 'form', string>>;

function AgentForm({ agent, onDone }: { agent: AgentDto | null; onDone: () => void }) {
  const id = useId();
  const [name, setName] = useState(agent?.name ?? '');
  const [description, setDescription] = useState(agent?.description ?? '');
  const [prompt, setPrompt] = useState(agent?.prompt ?? '');
  const [tools, setTools] = useState(agent?.tools?.join(', ') ?? '');
  const [model, setModel] = useState<AgentModel>(agent?.model ?? 'inherit');
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = agentInputSchema.safeParse({
      name,
      description,
      prompt,
      tools: parseTools(tools),
      model,
    });
    if (!parsed.success) {
      const next: Errors = {};
      for (const issue of parsed.error.issues) {
        const field = issue.path[0];
        const key =
          field === 'name' || field === 'description' || field === 'prompt' ? field : 'tools';
        next[key] ??= issue.message;
      }
      setErrors(next);
      return;
    }
    setBusy(true);
    setErrors({});
    try {
      if (agent) {
        const { description: d, prompt: p, tools: t, model: m } = parsed.data;
        await api(`/api/agents/${encodeURIComponent(agent.id)}`, agentDtoSchema, {
          method: 'PATCH',
          body: { description: d, prompt: p, tools: t, model: m },
        });
      } else {
        await api('/api/agents', agentDtoSchema, { method: 'POST', body: parsed.data });
      }
      onDone();
    } catch (error) {
      if (error instanceof ApiError) {
        const field = error.field?.split('.')[0];
        setErrors(
          field === 'name' || field === 'description' || field === 'prompt' || field === 'tools'
            ? { [field]: error.message }
            : error.code === 'agent_exists'
              ? { name: error.message }
              : { form: error.message },
        );
      } else setErrors({ form: 'No se pudo guardar el agente.' });
      setBusy(false);
    }
  }

  async function remove() {
    if (!agent) return;
    setBusy(true);
    try {
      await api(`/api/agents/${encodeURIComponent(agent.id)}`, z.unknown(), { method: 'DELETE' });
      onDone();
    } catch (error) {
      setErrors({ form: error instanceof ApiError ? error.message : 'No se pudo borrar.' });
      setConfirming(false);
      setBusy(false);
    }
  }

  const field = (key: string) => `${id}-${key}`;
  return (
    <form onSubmit={(e) => void submit(e)} noValidate className="space-y-5">
      <h2 className="text-lg font-semibold">{agent ? `Agente ${agent.name}` : 'Nuevo agente'}</h2>
      <Field
        id={field('name')}
        label="Nombre"
        error={errors.name}
        hint={
          agent
            ? 'El nombre no cambia: las orquestaciones lo usan.'
            : 'Por ejemplo reviewer o test-writer.'
        }
      >
        <input
          id={field('name')}
          value={name}
          disabled={agent !== null}
          onChange={(e) => setName(e.target.value)}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={errors.name ? true : undefined}
          className={`${inputClass} font-mono disabled:opacity-60`}
        />
      </Field>
      <Field
        id={field('description')}
        label="Cuándo usarlo"
        error={errors.description}
        hint="Claude decide a quién delegar por esta descripción."
      >
        <textarea
          id={field('description')}
          value={description}
          rows={2}
          onChange={(e) => setDescription(e.target.value)}
          aria-invalid={errors.description ? true : undefined}
          className={inputClass}
        />
      </Field>
      <Field id={field('prompt')} label="Instrucciones" error={errors.prompt}>
        <textarea
          id={field('prompt')}
          value={prompt}
          rows={10}
          onChange={(e) => setPrompt(e.target.value)}
          aria-invalid={errors.prompt ? true : undefined}
          placeholder="Eres un revisor de código. Revisa los cambios pendientes y…"
          className={`${inputClass} font-mono text-sm`}
        />
      </Field>
      <Field
        id={field('tools')}
        label="Herramientas"
        optional
        error={errors.tools}
        hint="Separadas por coma (Read, Grep, Glob, Bash, Edit, Write…). Vacío: todas las del proyecto. Las reglas del pod se aplican igual."
      >
        <input
          id={field('tools')}
          value={tools}
          onChange={(e) => setTools(e.target.value)}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={errors.tools ? true : undefined}
          className={`${inputClass} font-mono`}
        />
      </Field>
      <Field id={field('model')} label="Modelo">
        <select
          id={field('model')}
          value={model}
          onChange={(e) => setModel(e.target.value as AgentModel)}
          className={inputClass}
        >
          {AGENT_MODELS.map((m) => (
            <option key={m} value={m}>
              {modelLabels[m]}
            </option>
          ))}
        </select>
      </Field>
      {errors.form && (
        <p
          role="alert"
          className="rounded-xl bg-red-500/10 p-3 text-sm text-red-300 ring-1 ring-red-500/30"
        >
          {errors.form}
        </p>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
        {agent && (
          <button
            type="button"
            onClick={() => setConfirming(true)}
            className="rounded-xl px-4 py-3 text-red-300 hover:bg-red-500/10 lg:py-2 sm:mr-auto"
          >
            Borrar
          </button>
        )}
        <button
          type="button"
          onClick={onDone}
          className="rounded-xl px-4 py-3 text-zinc-300 hover:bg-zinc-900 lg:py-2 sm:ml-auto"
        >
          Cancelar
        </button>
        <button
          type="submit"
          disabled={busy}
          className="rounded-xl bg-emerald-500 px-5 py-3 font-medium text-emerald-950 disabled:opacity-60 lg:py-2"
        >
          {busy ? 'Guardando…' : 'Guardar'}
        </button>
      </div>
      {confirming && agent && (
        <ConfirmDialog
          title={`¿Borrar el agente ${agent.name}?`}
          confirmLabel="Borrar"
          busyLabel="Borrando…"
          busy={busy}
          error={null}
          onConfirm={() => void remove()}
          onCancel={() => setConfirming(false)}
        >
          Deja de estar disponible en todos los proyectos. Las orquestaciones que lo usan no podrán
          correr hasta que lo cambies.
        </ConfirmDialog>
      )}
    </form>
  );
}
