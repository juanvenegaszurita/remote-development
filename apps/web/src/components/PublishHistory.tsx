import { useEffect, useState } from 'react';
import { publishRecordSchema, rollbackResultSchema, type PublishRecord } from '@devpod/shared';
import { z } from 'zod';
import { api, ApiError } from '../api.js';
import { onDeploy } from '../projectEvents.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { Icon } from './Icon.js';
import { repoName } from './PublishButton.js';

type HistoryState =
  | { status: 'loading' }
  | { status: 'ready'; publishes: PublishRecord[] }
  | { status: 'error'; message: string };

const when = (iso: string) => {
  // SQLite keeps UTC as "YYYY-MM-DDTHH:MM:SS.sssZ".
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleString('es', { dateStyle: 'short', timeStyle: 'short' });
};

const deployLabel: Record<NonNullable<PublishRecord['deployStatus']>, string> = {
  building: 'construyendo',
  running: 'en línea',
  failed: 'deploy falló',
};

/** Whether `publish` is the newest one that pushed fine for its repo. */
function newestOf(publishes: PublishRecord[], publish: PublishRecord): boolean {
  const first = publishes.find(
    (p) =>
      p.status === 'pushed' && p.commit !== null && (p.repo ?? 'main') === (publish.repo ?? 'main'),
  );
  return first?.id === publish.id;
}

/** The project's publishes, newest first; read again after each publish and deploy change. */
export function PublishHistory({ projectId }: { projectId: string }) {
  const [state, setState] = useState<HistoryState>({ status: 'loading' });
  const [tick, setTick] = useState(0);
  // The publish whose version the person is about to deploy again, and what happened after.
  const [asking, setAsking] = useState<PublishRecord | null>(null);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    api(`/api/projects/${encodeURIComponent(projectId)}/publishes`, z.array(publishRecordSchema), {
      signal: controller.signal,
    }).then(
      (publishes) => {
        if (!controller.signal.aborted) setState({ status: 'ready', publishes });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setState({
          status: 'error',
          message: error instanceof ApiError ? error.message : 'No se pudo leer el historial.',
        });
      },
    );
    return () => controller.abort();
  }, [projectId, tick]);

  useEffect(() => onDeploy(projectId, () => setTick((n) => n + 1)), [projectId]);
  const deployAgain = async (publish: PublishRecord) => {
    setSending(true);
    setProblem(null);
    try {
      const result = await api(
        `/api/projects/${encodeURIComponent(projectId)}/publishes/${encodeURIComponent(publish.id)}/rollback`,
        rollbackResultSchema,
        { method: 'POST' },
      );
      setNotice(
        result.mode === 'latest'
          ? `Coolify vuelve a construir la versión más nueva (${result.commit.slice(0, 7)}).`
          : `Coolify está desplegando la versión ${result.commit.slice(0, 7)}.`,
      );
      setAsking(null);
      setTick((n) => n + 1);
    } catch (error) {
      setProblem(
        error instanceof ApiError ? error.message : 'No se pudo pedir el deploy a Coolify.',
      );
    } finally {
      setSending(false);
    }
  };
  // A workspace (F5): each publish says which repo it pushed.
  const severalRepos =
    state.status === 'ready' && state.publishes.some((p) => (p.repoPath ?? '') !== '');

  return (
    <section aria-label="Publicaciones" className="flex flex-col gap-2">
      <h3 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">Publicaciones</h3>
      {state.status === 'loading' && <p className="text-sm text-zinc-500">Cargando…</p>}
      {state.status === 'error' && <p className="text-sm text-red-300">{state.message}</p>}
      {state.status === 'ready' && state.publishes.length === 0 && (
        <p className="text-sm text-zinc-500">Todavía no publicas este proyecto.</p>
      )}
      {notice && (
        <p role="status" className="rounded-lg bg-sky-500/10 px-3 py-2 text-xs text-sky-200">
          {notice}
        </p>
      )}
      {state.status === 'ready' && state.publishes.some((p) => p.rolledBack) && (
        <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          Coolify está sirviendo una versión anterior (rollback). Tu código y Git no cambiaron. El
          próximo Publicar vuelve a la versión nueva, o puedes volver ahora con el botón de la
          publicación más nueva.
        </p>
      )}
      {state.status === 'ready' && state.publishes.length > 0 && (
        <ul className="flex flex-col divide-y divide-zinc-900 rounded-xl ring-1 ring-zinc-800">
          {state.publishes.map((p) => (
            <li key={p.id} className="flex flex-col gap-0.5 px-3 py-2.5">
              <p className="flex items-start gap-2 text-sm">
                <span
                  className={`mt-1.5 size-2 shrink-0 rounded-full ${
                    p.status === 'failed'
                      ? 'bg-red-400'
                      : p.deployStatus === 'failed'
                        ? 'bg-amber-400'
                        : 'bg-emerald-400'
                  }`}
                  aria-hidden="true"
                />
                <span className="min-w-0 break-words text-zinc-200">
                  {p.message.split('\n')[0]}
                </span>
              </p>
              <p className="flex flex-wrap items-center gap-x-2 pl-4 font-mono text-xs text-zinc-500">
                {severalRepos && (
                  <span className="inline-flex items-center gap-1 text-zinc-300">
                    <Icon name="folder" className="size-3" />
                    {repoName(p.repoPath ?? '')}
                  </span>
                )}
                {p.commit && <span>{p.commit.slice(0, 7)}</span>}
                <span className="inline-flex items-center gap-1">
                  <Icon name="branch" className="size-3" />
                  {p.branch}
                </span>
                <span>{when(p.createdAt)}</span>
                <span className={p.status === 'failed' ? 'text-red-300' : ''}>
                  {p.status === 'failed'
                    ? 'push falló'
                    : p.deployStatus
                      ? deployLabel[p.deployStatus]
                      : 'subido'}
                </span>
              </p>
              {p.status === 'failed' && p.error && (
                <p className="pl-4 text-xs break-words text-red-300/80">{p.error}</p>
              )}
              {p.rolledBack && (
                <p className="pl-4 text-xs font-medium text-amber-300">
                  Es la versión que Coolify sirve ahora (rollback)
                </p>
              )}
              {p.canRollback && (
                <div className="pt-1 pl-4">
                  <button
                    type="button"
                    onClick={() => {
                      setProblem(null);
                      setAsking(p);
                    }}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs text-zinc-300 ring-1 ring-zinc-700 hover:text-zinc-100"
                  >
                    <Icon name="undo" className="size-3.5" />
                    {newestOf(state.publishes, p)
                      ? 'Volver a la más nueva'
                      : 'Desplegar esta versión'}
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {asking && (
        <ConfirmDialog
          title={
            state.status === 'ready' && newestOf(state.publishes, asking)
              ? '¿Volver a la versión más nueva?'
              : '¿Desplegar esta versión?'
          }
          confirmLabel="Desplegar"
          busyLabel="Pidiendo a Coolify…"
          busy={sending}
          error={problem}
          onConfirm={() => void deployAgain(asking)}
          onCancel={() => setAsking(null)}
        >
          <p>
            Coolify construirá y desplegará el commit{' '}
            <span className="font-mono text-zinc-200">{asking.commit?.slice(0, 7)}</span> (
            {asking.message.split('\n')[0]}).
          </p>
          <p className="mt-2">
            Es un rollback solo en Coolify: tu código y Git no cambian. Mientras tanto la app sirve
            esa versión, hasta que publiques otra vez o vuelvas a la más nueva.
          </p>
        </ConfirmDialog>
      )}
    </section>
  );
}
