import { useState, type FormEvent, type ReactNode } from 'react';
import { ApiError } from '../api.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { Icon, type IconName } from './Icon.js';
import { Modal } from './Modal.js';

/** What an action of the explorer asks the person (F28). */
export type FileDialog =
  | { kind: 'create'; type: 'file' | 'dir'; folder: string }
  | { kind: 'menu'; path: string; type: 'file' | 'dir' }
  | { kind: 'rename'; path: string; type: 'file' | 'dir' }
  | { kind: 'delete'; path: string; type: 'file' | 'dir' };

const messageOf = (error: unknown): string =>
  error instanceof ApiError ? error.message : 'No se pudo completar. Inténtalo de nuevo.';

/** A path to type: for a new file or folder, and for renaming or moving. */
export function NameDialog(props: {
  title: string;
  label: string;
  hint?: ReactNode;
  initial: string;
  submit: string;
  onSubmit: (value: string) => Promise<void>;
  onClose: () => void;
}) {
  const [value, setValue] = useState(props.initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const clean = value.trim().replace(/^\/+/, '');
  const invalid = clean === '' || clean === props.initial || clean.endsWith('/');
  const send = async (event: FormEvent) => {
    event.preventDefault();
    // This form sits inside the explorer, not inside another form: nothing else to stop.
    event.stopPropagation();
    if (invalid || busy) return;
    setBusy(true);
    setError(null);
    try {
      await props.onSubmit(clean);
    } catch (failure) {
      setError(messageOf(failure));
      setBusy(false);
    }
  };
  return (
    <Modal title={props.title} onClose={props.onClose} busy={busy}>
      <form onSubmit={(event) => void send(event)} className="space-y-3">
        <label className="block text-sm text-zinc-300">
          {props.label}
          <input
            value={value}
            onChange={(event) => setValue(event.target.value)}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            className="mt-1 w-full rounded-lg bg-zinc-950 px-3 py-2.5 font-mono text-sm text-zinc-100 ring-1 ring-zinc-700 outline-none focus:ring-sky-500"
          />
        </label>
        {props.hint && <p className="text-xs text-zinc-500">{props.hint}</p>}
        {error && (
          <p role="alert" className="text-sm text-red-300">
            {error}
          </p>
        )}
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={busy || invalid}
            className="rounded-xl bg-sky-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-50"
          >
            {busy ? 'Un momento…' : props.submit}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** What can be done with a file or folder of the tree. */
export function EntryMenu(props: {
  path: string;
  type: 'file' | 'dir';
  onPick: (dialog: FileDialog) => void;
  onClose: () => void;
}) {
  const { path, type } = props;
  const item = (icon: IconName, label: string, dialog: FileDialog, danger = false) => (
    <button
      type="button"
      onClick={() => props.onPick(dialog)}
      className={`flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm hover:bg-zinc-800 ${danger ? 'text-red-300' : 'text-zinc-200'}`}
    >
      <Icon name={icon} className="size-4 shrink-0" />
      {label}
    </button>
  );
  return (
    <Modal title={path} onClose={props.onClose}>
      <div className="-mx-2 space-y-0.5">
        {type === 'dir' &&
          item('plus', 'Nuevo archivo aquí', { kind: 'create', type: 'file', folder: path })}
        {type === 'dir' &&
          item('folder', 'Nueva carpeta aquí', { kind: 'create', type: 'dir', folder: path })}
        {item('edit', 'Renombrar o mover', { kind: 'rename', path, type })}
        {item('trash', 'Eliminar', { kind: 'delete', path, type }, true)}
      </div>
    </Modal>
  );
}

/** Asks before deleting, saying what goes with it. */
export function DeleteDialog(props: {
  path: string;
  type: 'file' | 'dir';
  unsaved: boolean;
  onDelete: () => Promise<void>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <ConfirmDialog
      title={props.type === 'dir' ? '¿Eliminar la carpeta?' : '¿Eliminar el archivo?'}
      confirmLabel="Eliminar"
      busyLabel="Eliminando…"
      busy={busy}
      error={error}
      onConfirm={() => {
        setBusy(true);
        setError(null);
        props.onDelete().catch((failure: unknown) => {
          setError(messageOf(failure));
          setBusy(false);
        });
      }}
      onCancel={props.onClose}
    >
      <p>
        <span className="font-mono break-all text-zinc-200">{props.path}</span>
        {props.type === 'dir'
          ? ' y todo lo que tiene dentro se borran del proyecto.'
          : ' se borra del proyecto.'}{' '}
        No se puede deshacer desde aquí (en Cambios aparece como borrado hasta que publiques o
        descartes).
      </p>
      {props.unsaved && (
        <p className="mt-2 text-amber-300">Tiene cambios sin guardar en el editor: se pierden.</p>
      )}
    </ConfirmDialog>
  );
}
