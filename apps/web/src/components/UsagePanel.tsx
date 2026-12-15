import type { AppStatus, UsageWindow } from '@devpod/shared';

/** "a las 22:40" today; "el jue, 17 dic, a las 22:00" any other day. */
export function resetText(resetsAt: number, now: Date): string {
  const date = new Date(resetsAt * 1000);
  const time = date.toLocaleTimeString('es', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  if (date.toDateString() === now.toDateString()) return `Se reinicia a las ${time}`;
  const day = date.toLocaleDateString('es', { weekday: 'short', day: 'numeric', month: 'short' });
  return `Se reinicia el ${day}, a las ${time}`;
}

function UsageBar({ label, usage, now }: { label: string; usage: UsageWindow | null; now: Date }) {
  if (!usage) return null;
  // The number is from the last turn: once the window is over it no longer applies.
  const over = usage.resetsAt !== null && usage.resetsAt * 1000 <= now.getTime();
  const percent = over ? 0 : Math.round(usage.utilization * 100);
  const color = percent >= 90 ? 'bg-red-500' : percent >= 75 ? 'bg-amber-500' : 'bg-blue-500';
  return (
    <div>
      <div className="flex justify-between gap-2 text-sm text-zinc-200">
        <span>{label}</span>
        <span className="tabular-nums">{percent}%</span>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(100, percent)}
        className="mt-1 h-1.5 overflow-hidden rounded-full bg-zinc-700"
      >
        <div
          className={`h-full rounded-full ${color}`}
          style={{ width: `${Math.min(100, percent)}%` }}
        />
      </div>
      {usage.resetsAt !== null && (
        <p className="mt-1 text-xs text-zinc-500">
          {over ? 'Ya se reinició' : resetText(usage.resetsAt, now)}
        </p>
      )}
    </div>
  );
}

/** Use of the Claude subscription: the 5-hour session and the week (F13-01). */
export function UsagePanel({
  status,
  now = new Date(),
  className = '',
}: {
  status: AppStatus | null;
  now?: Date;
  className?: string;
}) {
  if (!status) return null;
  const usage = status.claudeUsage;
  return (
    <section aria-label="Uso de Claude" className={className}>
      <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">Uso</h2>
      {usage ? (
        <div
          className="mt-2 space-y-3"
          title={`Según el último turno: ${new Date(usage.updatedAt).toLocaleString('es', {
            dateStyle: 'short',
            timeStyle: 'short',
          })}`}
        >
          <UsageBar label="Sesión (5 h)" usage={usage.fiveHour} now={now} />
          <UsageBar label="Semanal (7 días)" usage={usage.sevenDay} now={now} />
        </div>
      ) : (
        <p className="mt-1 text-xs text-zinc-500">Aparece después del próximo mensaje a Claude.</p>
      )}
    </section>
  );
}
