import { useState } from 'react';
import type { ProjectDto } from '@devpod/shared';
import { ApiError } from '../api.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { Icon } from './Icon.js';
import { canManage } from './ProjectMembers.js';

/**
 * Deletes the open project for good. The user has to type its name: unlike archiving, nothing
 * stays on the server.
 */
export function DeleteProjectButton(props: {
  project: ProjectDto;
  onDelete: (id: string, confirm: string) => Promise<void>;
  className?: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const { project } = props;

  function close() {
    setOpen(false);
    setTyped('');
    setError(null);
  }

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await props.onDelete(project.id, typed);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo eliminar el proyecto.');
      setBusy(false);
    }
  }

  // A project still being created is not deleted: wait for it, or for it to fail.
  if (project.status === 'creating' || !canManage(project)) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Eliminar proyecto"
        title="Eliminar proyecto"
        className={
          props.className ??
          'grid size-9 place-items-center rounded-lg text-zinc-400 hover:bg-zinc-900 hover:text-red-300'
        }
      >
        <Icon name="trash" className="size-5" />
      </button>
      {open && (
        <ConfirmDialog
          title={`¿Eliminar ${project.name} para siempre?`}
          confirmLabel="Eliminar para siempre"
          busyLabel="Eliminando…"
          busy={busy}
          confirmDisabled={typed.trim() !== project.name.trim()}
          error={error}
          onConfirm={() => void confirm()}
          onCancel={close}
        >
          <p>
            Se borran del servidor la carpeta con todos sus repos (también lo que no publicaste),
            los chats y su historial, las fases de Spec-Driven, los tokens de GitHub del proyecto y
            lo que Claude guarda de sus conversaciones. No se puede deshacer.
          </p>
          <p className="mt-2">
            Los repos en GitHub y las apps de Coolify no se tocan: si ya no los quieres, bórralos
            allí.
          </p>
          <label className="mt-3 block text-zinc-300">
            Escribe <span className="font-mono text-zinc-100">{project.name}</span> para confirmar
            <input
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              className="mt-1 w-full rounded-lg bg-zinc-950 px-3 py-2 text-zinc-100 ring-1 ring-zinc-700 focus:outline-none focus:ring-red-400"
            />
          </label>
        </ConfirmDialog>
      )}
    </>
  );
}
