import type { ProjectStatus as Status } from '@devpod/shared';

const styles: Record<Status, { label: string; dot: string }> = {
  ready: { label: 'Listo', dot: 'bg-emerald-400' },
  creating: { label: 'Clonando', dot: 'bg-amber-400 animate-pulse' },
  error: { label: 'Error', dot: 'bg-red-400' },
  archived: { label: 'Archivado', dot: 'bg-zinc-500' },
};

export function ProjectStatus({ status }: { status: Status }) {
  const style = styles[status];
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-zinc-400">
      <span className={`size-1.5 rounded-full ${style.dot}`} aria-hidden="true" />
      {style.label}
    </span>
  );
}
