import { Icon } from './Icon.js';

/** The form arrives with the projects screen (F1-11). */
export function NewProjectButton({ className = '' }: { className?: string }) {
  return (
    <button
      type="button"
      disabled
      title="Próximamente"
      className={`inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 font-medium text-emerald-950 disabled:opacity-60 ${className}`}
    >
      <Icon name="plus" className="size-4" />
      Nuevo proyecto
    </button>
  );
}
