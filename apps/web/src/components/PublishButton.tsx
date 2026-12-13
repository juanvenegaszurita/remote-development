import { Icon } from './Icon.js';

/** Commit and push to the preview branch: arrives in phase 2. */
export function PublishButton({ className = '' }: { className?: string }) {
  return (
    <button
      type="button"
      disabled
      title="Disponible en la fase 2"
      className={`inline-flex items-center justify-center gap-2 rounded-xl bg-zinc-100 px-4 py-2 font-medium text-zinc-900 disabled:opacity-40 ${className}`}
    >
      <Icon name="upload" className="size-4" />
      Publicar
    </button>
  );
}
