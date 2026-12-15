import { useEffect, useId, useState, type FormEvent } from 'react';
import { projectMemberDtoSchema, type ProjectDto, type ProjectMemberDto } from '@devpod/shared';
import { z } from 'zod';
import { api, ApiError } from '../api.js';
import { inputClass } from './NewProjectForm.js';
import { UserBadge } from './UsersPage.js';

const message = (error: unknown, fallback: string) =>
  error instanceof ApiError ? error.message : fallback;

/** Can this person edit, archive or share the project? Unknown (no `access`): the server decides. */
export const canManage = (project: ProjectDto) => project.access !== 'shared';

/** Who can open a project, and sharing it by email (F11-02). */
export function ProjectMembers({ project }: { project: ProjectDto }) {
  const uid = useId();
  const base = `/api/projects/${encodeURIComponent(project.id)}/members`;
  const [members, setMembers] = useState<ProjectMemberDto[] | null>(null);
  const [version, setVersion] = useState(0);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    api(base, z.array(projectMemberDtoSchema), { signal: controller.signal }).then(
      setMembers,
      (err: unknown) => {
        if (!controller.signal.aborted)
          setError(message(err, 'No se pudo cargar quién tiene acceso.'));
      },
    );
    return () => controller.abort();
  }, [base, version]);

  async function share(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(base, projectMemberDtoSchema, { method: 'POST', body: { email } });
      setEmail('');
      setVersion((v) => v + 1);
    } catch (err) {
      setError(message(err, 'No se pudo compartir.'));
    } finally {
      setBusy(false);
    }
  }

  async function remove(member: ProjectMemberDto) {
    setBusy(true);
    setError(null);
    try {
      await api(`${base}/${encodeURIComponent(member.userId)}`, z.undefined(), {
        method: 'DELETE',
      });
      setVersion((v) => v + 1);
    } catch (err) {
      setError(message(err, 'No se pudo quitar el acceso.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby={`${uid}-title`} className="mt-10 border-t border-zinc-800 pt-8">
      <h3 id={`${uid}-title`} className="font-semibold">
        Compartir
      </h3>
      <p className="mt-1 mb-4 text-sm text-zinc-500">
        Quien lo tenga compartido puede chatear, ver los cambios y publicar; solo el dueño o un
        administrador lo edita, lo archiva o lo comparte. Los administradores ven todos los
        proyectos.
      </p>
      <form onSubmit={share} className="flex flex-col gap-2 sm:flex-row">
        <label htmlFor={`${uid}-email`} className="sr-only">
          Correo de la persona
        </label>
        <input
          id={`${uid}-email`}
          type="email"
          required
          placeholder="persona@gmail.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className={`${inputClass} sm:flex-1`}
        />
        <button
          type="submit"
          disabled={busy || email.trim() === ''}
          className="rounded-xl bg-zinc-800 px-4 py-3 font-medium text-zinc-100 ring-1 ring-zinc-700 disabled:opacity-50 lg:py-2.5 lg:text-sm"
        >
          Compartir
        </button>
      </form>
      {error && (
        <p role="alert" className="mt-2 text-sm text-red-400">
          {error}
        </p>
      )}
      <ul aria-label="Personas con acceso" className="mt-4 space-y-2">
        {members?.map((member) => (
          <li key={member.userId} className="flex items-center gap-3">
            <UserBadge
              user={{ id: member.userId, email: member.email, name: member.name, role: 'member' }}
            />
            <span className="min-w-0 flex-1 truncate text-sm">
              {member.email ?? member.name}
              {member.role === 'owner' && <span className="ml-2 text-xs text-zinc-500">dueño</span>}
            </span>
            {member.role === 'member' && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void remove(member)}
                aria-label={`Quitar el acceso de ${member.email ?? member.name}`}
                className="rounded-lg px-3 py-1.5 text-sm text-red-300 hover:bg-red-950/40 disabled:opacity-50"
              >
                Quitar
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
