import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { userDtoSchema, type CurrentUser, type UserDto, type UserRole } from '@devpod/shared';
import { z } from 'zod';
import { api, ApiError } from '../api.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { inputClass } from './NewProjectForm.js';

export const roleLabels: Record<UserRole, string> = {
  admin: 'Administrador',
  member: 'Miembro',
};

/** Two letters for a person: of the name, else of the email. */
export function initials(user: { name: string; email: string | null }): string {
  const source = user.name.trim() || (user.email ?? '').split('@')[0] || '?';
  const words = source.split(/[\s._-]+/).filter(Boolean);
  const letters =
    words.length > 1 ? `${words[0]?.[0] ?? ''}${words[1]?.[0] ?? ''}` : source.slice(0, 2);
  return letters.toUpperCase();
}

/** A round badge with the initials of whoever is logged in. */
export function UserBadge({ user, className = '' }: { user: CurrentUser; className?: string }) {
  const label = user.email ?? user.name;
  return (
    <span
      title={`${user.name || label} · ${roleLabels[user.role]}`}
      aria-label={`Sesión de ${label}`}
      className={`grid size-8 shrink-0 place-items-center rounded-full bg-emerald-900/60 text-xs font-semibold text-emerald-200 ring-1 ring-emerald-800 ${className}`}
    >
      {initials(user)}
    </span>
  );
}

const message = (error: unknown, fallback: string) =>
  error instanceof ApiError ? error.message : fallback;

/** People who can enter with a code by email, for admins: invite, change role, remove. */
export function UsersPage({ me }: { me: CurrentUser }) {
  const [users, setUsers] = useState<UserDto[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    api('/api/users', z.array(userDtoSchema), { signal: controller.signal }).then(
      (list) => {
        setUsers(list);
        setLoadError(null);
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setLoadError(message(error, 'No se pudo cargar la lista.'));
      },
    );
    return () => controller.abort();
  }, [version]);

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-2xl space-y-6 px-4 py-6 lg:px-6 lg:py-8">
        <div>
          <h2 className="text-lg font-semibold">Personas</h2>
          <p className="mt-1 text-sm text-zinc-500">
            Quienes pueden entrar con un código que les llega al correo. Un miembro ve sus proyectos
            y los que le compartan; un administrador ve todos, edita los agentes y administra esta
            lista.
          </p>
        </div>
        <InviteForm onAdded={reload} />
        {loadError && (
          <p role="alert" className="text-sm text-red-400">
            {loadError}
          </p>
        )}
        {users === null && !loadError ? (
          <p className="text-sm text-zinc-500" aria-busy="true">
            Cargando…
          </p>
        ) : (
          <ul className="divide-y divide-zinc-800 rounded-2xl ring-1 ring-zinc-800">
            {users?.length === 0 && (
              <li className="p-4 text-sm text-zinc-500">Todavía no invitaste a nadie.</li>
            )}
            {users?.map((user) => (
              <UserRow key={user.id} user={user} self={user.id === me.id} onChanged={reload} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function InviteForm({ onAdded }: { onAdded: () => void }) {
  const id = useId();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<UserRole>('member');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/api/users', userDtoSchema, { method: 'POST', body: { email, role } });
      setEmail('');
      setRole('member');
      onAdded();
    } catch (err) {
      setError(message(err, 'No se pudo agregar.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-2">
      <label htmlFor={`${id}-email`} className="block text-sm text-zinc-300">
        Invitar por correo
      </label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          id={`${id}-email`}
          type="email"
          required
          autoComplete="off"
          placeholder="persona@gmail.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          aria-invalid={error !== null}
          className={`${inputClass} sm:flex-1`}
        />
        <select
          aria-label="Rol"
          value={role}
          onChange={(e) => setRole(e.target.value as UserRole)}
          className={`${inputClass} sm:w-44`}
        >
          <option value="member">{roleLabels.member}</option>
          <option value="admin">{roleLabels.admin}</option>
        </select>
        <button
          type="submit"
          disabled={busy || email.trim() === ''}
          className="rounded-xl bg-emerald-500 px-4 py-3 font-medium text-emerald-950 disabled:opacity-50 lg:py-2.5 lg:text-sm"
        >
          {busy ? 'Agregando…' : 'Agregar'}
        </button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}
    </form>
  );
}

function UserRow(props: { user: UserDto; self: boolean; onChanged: () => void }) {
  const { user } = props;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const locked = props.self || user.fromEnv;

  async function setRole(role: UserRole) {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/users/${encodeURIComponent(user.id)}`, userDtoSchema, {
        method: 'PATCH',
        body: { role },
      });
      props.onChanged();
    } catch (err) {
      setError(message(err, 'No se pudo cambiar el rol.'));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/users/${encodeURIComponent(user.id)}`, z.undefined(), { method: 'DELETE' });
      setConfirming(false);
      props.onChanged();
    } catch (err) {
      setError(message(err, 'No se pudo quitar.'));
      setBusy(false);
    }
  }

  return (
    <li className="flex flex-wrap items-center gap-3 p-4">
      <UserBadge user={user} />
      <div className="min-w-0 grow basis-[calc(100%-3.5rem)] sm:basis-0">
        <p className="truncate text-sm text-zinc-100">
          {user.name || user.email}
          {props.self && <span className="ml-2 text-xs text-zinc-500">(tú)</span>}
        </p>
        <p className="truncate text-xs text-zinc-500">
          {user.name ? `${user.email} · ` : ''}
          {user.lastLoginAt ? 'Ya entró' : 'Todavía no entra'}
          {user.fromEnv && ' · por ADMIN_EMAILS'}
        </p>
        {error && (
          <p role="alert" className="mt-1 text-xs text-red-400">
            {error}
          </p>
        )}
      </div>
      <div className="ml-11 flex items-center gap-2 sm:ml-0">
        <select
          aria-label={`Rol de ${user.email}`}
          value={user.role}
          disabled={locked || busy}
          onChange={(e) => void setRole(e.target.value as UserRole)}
          className="rounded-lg bg-zinc-900 px-2 py-2 text-sm ring-1 ring-zinc-800 disabled:opacity-60"
        >
          <option value="member">{roleLabels.member}</option>
          <option value="admin">{roleLabels.admin}</option>
        </select>
        {!locked && (
          <button
            type="button"
            onClick={() => setConfirming(true)}
            className="rounded-lg px-3 py-2 text-sm text-red-300 hover:bg-red-950/40"
          >
            Quitar
          </button>
        )}
      </div>
      {confirming && (
        <ConfirmDialog
          title={`¿Quitar a ${user.email}?`}
          confirmLabel="Quitar"
          busyLabel="Quitando…"
          busy={busy}
          error={error}
          onConfirm={() => void remove()}
          onCancel={() => setConfirming(false)}
        >
          Se cierran sus sesiones y deja de ver los proyectos. Sus proyectos siguen ahí para los
          administradores.
        </ConfirmDialog>
      )}
    </li>
  );
}

/** The people page for admins; a note for anyone else who opens #/users. */
export function UsersOrNothing({ user }: { user: CurrentUser }) {
  if (user.role === 'admin') return <UsersPage me={user} />;
  return (
    <p className="p-6 text-sm text-zinc-400">Solo un administrador puede ver a las personas.</p>
  );
}
