import { useEffect, useState } from 'react';
import { publishRecordSchema, type PublishRecord } from '@devpod/shared';
import { z } from 'zod';
import { api, ApiError } from '../api.js';
import { onDeploy } from '../projectEvents.js';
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

/** The project's publishes, newest first; read again after each publish and deploy change. */
export function PublishHistory({ projectId }: { projectId: string }) {
  const [state, setState] = useState<HistoryState>({ status: 'loading' });
  const [tick, setTick] = useState(0);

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
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
