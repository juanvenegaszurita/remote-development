import { useState, type FormEvent } from 'react';
import { ApiError } from '../api.js';
import { databaseApi } from '../hooks/useDatabase.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { Modal } from './Modal.js';

export interface EditTarget {
  schema: string;
  table: string;
  column: string;
  type?: string | undefined;
  nullable?: boolean | undefined;
  /** What the cell shows now. */
  current: string | null;
  /** The primary key of its row, as the table showed it. */
  key: Record<string, string>;
}

const shown = (value: string | null): string => (value === null ? 'NULL' : value);
const cut = (value: string): string => (value.length > 300 ? `${value.slice(0, 300)}…` : value);

/**
 * Edits one cell of one row (F34). It asks twice: the new value, and then a confirmation that
 * says what changes, in which row, from what to what. Only then does anything reach the database.
 */
export function CellEditor(props: {
  projectId: string;
  target: EditTarget;
  onSaved: () => void;
  onClose: () => void;
}) {
  const { target } = props;
  const [value, setValue] = useState(target.current ?? '');
  const [isNull, setIsNull] = useState(target.current === null);
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const next: string | null = isNull ? null : value;
  const unchanged = next === target.current;
  const canBeNull = target.nullable !== false;

  const review = (event: FormEvent) => {
    event.preventDefault();
    // This form is inside the explorer's window, not inside another form.
    event.stopPropagation();
    if (!unchanged) setReviewing(true);
  };

  const save = () => {
    setBusy(true);
    setError(null);
    databaseApi
      .updateRow(props.projectId, {
        schema: target.schema,
        name: target.table,
        key: target.key,
        column: target.column,
        value: next,
        commit: true,
      })
      .then(
        () => props.onSaved(),
        (failure: unknown) => {
          setError(failure instanceof ApiError ? failure.message : 'No se pudo guardar el cambio.');
          setBusy(false);
        },
      );
  };

  return (
    <Modal title={`Editar ${target.column}`} onClose={props.onClose} busy={busy}>
      <form onSubmit={review} className="space-y-3">
        <p className="font-mono text-xs text-zinc-500">
          {target.schema}.{target.table} ·{' '}
          {Object.entries(target.key)
            .map(([column, v]) => `${column} = ${v}`)
            .join(', ')}
          {target.type && ` · ${target.type}`}
        </p>
        <label className="block text-sm text-zinc-300">
          Nuevo valor
          <textarea
            value={value}
            onChange={(event) => {
              setValue(event.target.value);
              setIsNull(false);
            }}
            disabled={isNull}
            rows={4}
            spellCheck={false}
            className="mt-1 w-full rounded-lg bg-zinc-950 p-3 font-mono text-sm text-zinc-100 ring-1 ring-zinc-700 outline-none focus:ring-sky-500 disabled:opacity-50"
          />
        </label>
        {canBeNull && (
          <label className="flex items-center gap-2 text-sm text-zinc-300">
            <input
              type="checkbox"
              checked={isNull}
              onChange={(event) => setIsNull(event.target.checked)}
              className="size-4"
            />
            Dejar en NULL
          </label>
        )}
        <p className="text-xs text-zinc-500">
          El valor se manda como texto y Postgres lo convierte al tipo de la columna. Antes de
          guardar te pido confirmar.
        </p>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={props.onClose}
            className="rounded-xl px-4 py-2.5 text-sm text-zinc-300 hover:bg-zinc-800"
          >
            Cancelar
          </button>
          <button
            type="submit"
            disabled={unchanged}
            className="rounded-xl bg-sky-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-50"
          >
            Revisar cambio
          </button>
        </div>
      </form>
      {reviewing && (
        <ConfirmDialog
          title="¿Guardar este cambio?"
          confirmLabel="Guardar cambio"
          busyLabel="Guardando…"
          busy={busy}
          error={error}
          onConfirm={save}
          onCancel={() => {
            setReviewing(false);
            setError(null);
          }}
        >
          <p>
            Se cambia <span className="font-mono text-zinc-200">{target.column}</span> de una fila
            de{' '}
            <span className="font-mono text-zinc-200">
              {target.schema}.{target.table}
            </span>{' '}
            (
            {Object.entries(target.key)
              .map(([column, v]) => `${column} = ${v}`)
              .join(', ')}
            ). Se guarda de inmediato y no se puede deshacer desde aquí.
          </p>
          <dl className="mt-2 space-y-1 font-mono text-xs">
            <div>
              <dt className="text-zinc-500">Antes</dt>
              <dd className="break-words whitespace-pre-wrap text-red-200">
                {cut(shown(target.current))}
              </dd>
            </div>
            <div>
              <dt className="text-zinc-500">Después</dt>
              <dd className="break-words whitespace-pre-wrap text-emerald-200">
                {cut(shown(next))}
              </dd>
            </div>
          </dl>
        </ConfirmDialog>
      )}
    </Modal>
  );
}
