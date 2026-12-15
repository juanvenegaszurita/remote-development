import { useState } from 'react';
import type { ProjectDto } from '@devpod/shared';
import { ApiError } from '../api.js';
import { useDiff } from '../hooks/useDiff.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { Icon } from './Icon.js';
import { canManage } from './ProjectMembers.js';

/** Warns about changes that were never published (they stay in the folder only). */
function PendingChanges({ projectId }: { projectId: string }) {
  const { state } = useDiff(projectId);
  if (state.status === 'loading') return <p className="mt-2 text-zinc-500">Revisando cambios…</p>;
  if (state.status === 'error') {
    return <p className="mt-2 text-amber-300">No se pudo revisar si hay cambios sin publicar.</p>;
  }
  const count = state.diff.files.length;
  if (count === 0) return null;
  return (
    <p className="mt-2 text-amber-300" role="note">
      Hay {count === 1 ? '1 archivo' : `${count} archivos`} con cambios sin publicar. Se quedan en
      la carpeta del servidor, pero ya no podrás publicarlos desde aquí.
    </p>
  );
}

/** Archive the open project, after a confirmation that says what happens. */
export function ArchiveButton(props: {
  project: ProjectDto;
  onArchive: (id: string) => Promise<void>;
  className?: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await props.onArchive(props.project.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo archivar el proyecto.');
      setBusy(false);
    }
  }

  if (props.project.status !== 'ready' || !canManage(props.project)) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Archivar proyecto"
        title="Archivar proyecto"
        className={
          props.className ??
          'grid size-9 place-items-center rounded-lg text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100'
        }
      >
        <Icon name="archive" className="size-5" />
      </button>
      {open && (
        <ConfirmDialog
          title={`¿Archivar ${props.project.name}?`}
          confirmLabel="Archivar"
          busyLabel="Archivando…"
          busy={busy}
          error={error}
          onConfirm={() => void confirm()}
          onCancel={() => {
            setOpen(false);
            setError(null);
          }}
        >
          <p>
            Sale de la lista, sus chats dejan de aceptar mensajes y se borra su token de GitHub. La
            carpeta y el historial quedan en el servidor, y el nombre sigue ocupado.
          </p>
          <PendingChanges projectId={props.project.id} />
        </ConfirmDialog>
      )}
    </>
  );
}
