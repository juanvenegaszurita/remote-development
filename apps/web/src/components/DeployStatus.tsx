import type { DeployState } from '@devpod/shared';
import { useDeploy } from '../hooks/useDeploy.js';
import { Icon } from './Icon.js';

export const deployStyles: Record<DeployState, { label: string; dot: string }> = {
  building: { label: 'Construyendo', dot: 'bg-amber-400 animate-pulse' },
  running: { label: 'En línea', dot: 'bg-emerald-400' },
  failed: { label: 'Falló', dot: 'bg-red-400' },
  none: { label: 'Sin deploy', dot: 'bg-zinc-500' },
  unconfigured: { label: 'Sin Coolify', dot: 'bg-zinc-600' },
  unknown: { label: 'Sin datos', dot: 'bg-zinc-500' },
};

/** Desktop top bar: "Preview: <state>", a link when the app has a URL. */
export function DeployChip({ projectId }: { projectId: string }) {
  const state = useDeploy(projectId);
  const deploy = state.status === 'ready' ? state.deploy : null;
  const style = deploy ? deployStyles[deploy.state] : null;
  const title =
    state.status === 'error' ? state.message : (deploy?.message ?? deploy?.url ?? undefined);
  const body = (
    <>
      <Icon name="globe" className="size-4" />
      Preview:
      {style ? (
        <>
          <span className={`size-1.5 rounded-full ${style.dot}`} aria-hidden="true" />
          {style.label}
        </>
      ) : (
        <span>{state.status === 'loading' ? '…' : 'sin datos'}</span>
      )}
      {deploy?.url && <Icon name="external" className="size-3.5" />}
    </>
  );
  const className =
    'inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-sm text-zinc-400 ring-1 ring-zinc-800';
  return deploy?.url ? (
    <a
      href={deploy.url}
      target="_blank"
      rel="noopener noreferrer"
      title={title}
      className={`${className} hover:bg-zinc-900 hover:text-zinc-100`}
    >
      {body}
    </a>
  ) : (
    <span className={className} title={title}>
      {body}
    </span>
  );
}
