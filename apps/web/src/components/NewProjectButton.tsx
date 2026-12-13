import { Icon } from './Icon.js';

export function NewProjectButton({
  onClick,
  active = false,
  className = '',
}: {
  onClick: () => void;
  active?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      className={`inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 font-medium text-emerald-950 hover:bg-emerald-400 active:bg-emerald-600 ${className}`}
    >
      <Icon name="plus" className="size-4" />
      Nuevo proyecto
    </button>
  );
}
