import type { ReactNode } from 'react';

export const inputClass =
  'w-full rounded-xl bg-zinc-900 px-3 py-3 text-base ring-1 ring-zinc-800 placeholder:text-zinc-600 focus:ring-2 focus:ring-emerald-500 focus:outline-none aria-invalid:ring-red-500/70 lg:py-2.5 lg:text-sm';

export function Field(props: {
  id: string;
  label: string;
  optional?: boolean;
  hint?: ReactNode;
  error?: string | undefined;
  children: ReactNode;
}) {
  return (
    <div>
      <label htmlFor={props.id} className="mb-1.5 flex items-baseline gap-2 text-sm text-zinc-300">
        {props.label}
        {props.optional && <span className="text-xs text-zinc-500">Opcional</span>}
      </label>
      {props.children}
      {props.error ? (
        <p id={`${props.id}-error`} className="mt-1.5 text-sm text-red-400">
          {props.error}
        </p>
      ) : (
        props.hint && (
          <p id={`${props.id}-hint`} className="mt-1.5 text-sm text-zinc-500">
            {props.hint}
          </p>
        )
      )}
    </div>
  );
}
