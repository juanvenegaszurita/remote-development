import { useEffect, useId, useState, type FormEvent } from 'react';
import {
  orchestrationDtoSchema,
  orchestrationInputSchema,
  ORCHESTRATION_TEMPLATE,
  planOrchestration,
  type OrchestrationDto,
} from '@devpod/shared';
import { z } from 'zod';
import { api, ApiError } from '../api.js';
import { useAgents } from './AgentsPanel.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { EmptyState } from './EmptyState.js';
import { Icon } from './Icon.js';
import { MermaidDiagram } from './MermaidDiagram.js';
import { Field, inputClass } from './NewProjectForm.js';

export type OrchestrationsState =
  | { status: 'loading' }
  | { status: 'ready'; orchestrations: OrchestrationDto[] }
  | { status: 'error'; message: string };

/** The global orchestrations (F10-02). */
export function useOrchestrations() {
  const [state, setState] = useState<OrchestrationsState>({ status: 'loading' });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api('/api/orchestrations', z.array(orchestrationDtoSchema), {
      signal: controller.signal,
    }).then(
      (orchestrations) => setState({ status: 'ready', orchestrations }),
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setState({
          status: 'error',
          message:
            error instanceof ApiError ? error.message : 'No se pudieron cargar las orquestaciones.',
        });
      },
    );
    return () => controller.abort();
  }, [version]);
  return { state, reload: () => setVersion((v) => v + 1) };
}

/** A value that settles `ms` after its last change (the preview does not redraw per key). */
function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/** List and editor of the orchestrations. */
/** readOnly: members use them but only admins change them (F11-02). */
export function OrchestrationsPanel({ readOnly = false }: { readOnly?: boolean } = {}) {
  const { state, reload } = useOrchestrations();
  const [editing, setEditing] = useState<OrchestrationDto | 'new' | null>(null);

  if (editing !== null) {
    return (
      <OrchestrationForm
        orchestration={editing === 'new' ? null : editing}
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
      <EmptyState icon="flow" title="No se pudieron cargar las orquestaciones">
        {state.message}
      </EmptyState>
    );
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-prose text-sm text-zinc-500">
          Un diagrama de Mermaid cuyos nodos son agentes. Al correrla en un proyecto, cada nodo es
          un paso como su agente, en el orden de las flechas, y recibe lo que entregaron los pasos
          que apuntan a él.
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
            Nueva orquestación
          </button>
        )}
      </div>
      {state.orchestrations.length === 0 ? (
        <EmptyState icon="flow" title="Aún no hay orquestaciones">
          Crea una para encadenar agentes, por ejemplo planificar, programar y revisar.
        </EmptyState>
      ) : (
        <ul className="divide-y divide-zinc-800 rounded-xl ring-1 ring-zinc-800">
          {state.orchestrations.map((o) => (
            <li key={o.id}>
              {readOnly ? (
                <div className="flex w-full flex-col items-start gap-0.5 px-4 py-3 text-left">
                  <span className="text-sm font-medium text-zinc-100">{o.name}</span>
                  {o.description && (
                    <span className="line-clamp-2 text-sm text-zinc-400">{o.description}</span>
                  )}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setEditing(o)}
                  className="flex w-full flex-col items-start gap-0.5 px-4 py-3 text-left hover:bg-zinc-900"
                >
                  <span className="text-sm font-medium text-zinc-100">{o.name}</span>
                  {o.description && (
                    <span className="line-clamp-2 text-sm text-zinc-400">{o.description}</span>
                  )}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type Errors = Partial<Record<'name' | 'description' | 'source' | 'form', string>>;

function OrchestrationForm({
  orchestration,
  onDone,
}: {
  orchestration: OrchestrationDto | null;
  onDone: () => void;
}) {
  const id = useId();
  const agents = useAgents();
  const [name, setName] = useState(orchestration?.name ?? '');
  const [description, setDescription] = useState(orchestration?.description ?? '');
  const [source, setSource] = useState(orchestration?.source ?? ORCHESTRATION_TEMPLATE);
  const [errors, setErrors] = useState<Errors>({});
  const [serverProblems, setServerProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const preview = useSettled(source, 400);

  const agentNames =
    agents.state.status === 'ready' ? agents.state.agents.map((a) => a.name) : null;
  const plan = agentNames === null ? null : planOrchestration(preview, agentNames);
  const problems = plan && !plan.ok ? plan.errors : serverProblems;

  async function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = orchestrationInputSchema.safeParse({ name, description, source });
    if (!parsed.success) {
      const next: Errors = {};
      for (const issue of parsed.error.issues) {
        const field = issue.path[0];
        if (field === 'name' || field === 'description' || field === 'source') {
          next[field] ??= issue.message;
        }
      }
      setErrors(next);
      return;
    }
    if (agentNames !== null) {
      const check = planOrchestration(parsed.data.source, agentNames);
      if (!check.ok) {
        setErrors({ source: 'Corrige el diagrama antes de guardar.' });
        return;
      }
    }
    setBusy(true);
    setErrors({});
    setServerProblems([]);
    try {
      await api(
        orchestration
          ? `/api/orchestrations/${encodeURIComponent(orchestration.id)}`
          : '/api/orchestrations',
        orchestrationDtoSchema,
        { method: orchestration ? 'PATCH' : 'POST', body: parsed.data },
      );
      onDone();
    } catch (error) {
      if (error instanceof ApiError) {
        const body = error.body as { errors?: unknown } | undefined;
        if (Array.isArray(body?.errors)) setServerProblems(body.errors.map(String));
        setErrors(
          error.code === 'orchestration_exists'
            ? { name: error.message }
            : error.field === 'source'
              ? { source: 'Corrige el diagrama antes de guardar.' }
              : { form: error.message },
        );
      } else setErrors({ form: 'No se pudo guardar la orquestación.' });
      setBusy(false);
    }
  }

  async function remove() {
    if (!orchestration) return;
    setBusy(true);
    try {
      await api(`/api/orchestrations/${encodeURIComponent(orchestration.id)}`, z.unknown(), {
        method: 'DELETE',
      });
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
      <h2 className="text-lg font-semibold">
        {orchestration ? orchestration.name : 'Nueva orquestación'}
      </h2>
      <Field id={field('name')} label="Nombre" error={errors.name}>
        <input
          id={field('name')}
          value={name}
          onChange={(e) => setName(e.target.value)}
          aria-invalid={errors.name ? true : undefined}
          className={inputClass}
        />
      </Field>
      <Field id={field('description')} label="Descripción" optional error={errors.description}>
        <input
          id={field('description')}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          className={inputClass}
        />
      </Field>
      <Field
        id={field('source')}
        label="Diagrama (Mermaid)"
        error={errors.source}
        hint={
          <>
            Cada nodo es <code className="text-zinc-300">id[agente: instrucción]</code> o el nombre
            de un agente; las flechas marcan el orden (
            <code className="text-zinc-300">a --&gt; b</code>,{' '}
            <code className="text-zinc-300">a --&gt;|texto| b</code>,{' '}
            <code className="text-zinc-300">a --&gt; b &amp; c</code>). Sin ciclos.
          </>
        }
      >
        <textarea
          id={field('source')}
          value={source}
          rows={10}
          spellCheck={false}
          autoCapitalize="none"
          autoCorrect="off"
          onChange={(e) => {
            setSource(e.target.value);
            setServerProblems([]);
          }}
          aria-invalid={errors.source ? true : undefined}
          className={`${inputClass} font-mono text-sm`}
        />
      </Field>
      {agentNames !== null && agentNames.length > 0 && (
        <p className="text-xs text-zinc-500">
          Agentes:{' '}
          {agentNames.map((n, i) => (
            <span key={n}>
              {i > 0 && ', '}
              <code className="text-zinc-300">{n}</code>
            </span>
          ))}
        </p>
      )}
      {agentNames !== null && agentNames.length === 0 && (
        <p className="text-sm text-amber-300">
          Todavía no hay agentes: créalos en la pestaña Agentes.
        </p>
      )}
      <section aria-label="Vista previa" className="space-y-2">
        <h3 className="text-sm text-zinc-300">Vista previa</h3>
        {problems.length > 0 && (
          <ul
            aria-label="Problemas del diagrama"
            className="list-inside list-disc space-y-1 rounded-xl bg-amber-500/10 p-3 text-sm text-amber-200 ring-1 ring-amber-500/30"
          >
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
        {plan?.ok && (
          <p className="text-xs text-zinc-500">Orden de los pasos: {plan.order.join(' → ')}</p>
        )}
        <MermaidDiagram source={preview} label="Vista previa del diagrama" />
      </section>
      {errors.form && (
        <p
          role="alert"
          className="rounded-xl bg-red-500/10 p-3 text-sm text-red-300 ring-1 ring-red-500/30"
        >
          {errors.form}
        </p>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
        {orchestration && (
          <button
            type="button"
            onClick={() => setConfirming(true)}
            className="rounded-xl px-4 py-3 text-red-300 hover:bg-red-500/10 sm:mr-auto lg:py-2"
          >
            Borrar
          </button>
        )}
        <button
          type="button"
          onClick={onDone}
          className="rounded-xl px-4 py-3 text-zinc-300 hover:bg-zinc-900 sm:ml-auto lg:py-2"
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
      {confirming && orchestration && (
        <ConfirmDialog
          title={`¿Borrar «${orchestration.name}»?`}
          confirmLabel="Borrar"
          busyLabel="Borrando…"
          busy={busy}
          error={null}
          onConfirm={() => void remove()}
          onCancel={() => setConfirming(false)}
        >
          Las ejecuciones que ya corrieron se quedan en sus proyectos.
        </ConfirmDialog>
      )}
    </form>
  );
}
