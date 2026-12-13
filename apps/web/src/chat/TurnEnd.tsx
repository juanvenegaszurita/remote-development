import type { MessageContent } from '@devpod/shared';

type TurnEndContent = Extract<MessageContent, { kind: 'turn_end' }>;

const labels: Record<TurnEndContent['status'], string> = {
  completed: 'Listo',
  stopped: 'Detenido',
  failed: 'Falló',
  sandbox_unavailable: 'Sandbox no disponible',
};

export const formatDuration = (ms: number) => {
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
};

export function TurnEnd({ end }: { end: TurnEndContent }) {
  const parts = [labels[end.status]];
  if (end.durationMs !== null) parts.push(formatDuration(end.durationMs));
  if (end.numTurns !== null && end.numTurns > 1) parts.push(`${end.numTurns} pasos`);
  return (
    <div className="flex items-center gap-3 text-xs text-zinc-600" role="separator">
      <span className="h-px flex-1 bg-zinc-800" />
      <span className={end.status === 'completed' ? '' : 'text-zinc-400'}>{parts.join(' · ')}</span>
      <span className="h-px flex-1 bg-zinc-800" />
    </div>
  );
}
