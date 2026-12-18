import { useId, useState, type FormEvent } from 'react';
import {
  addRepoInputSchema,
  projectRepoDtoSchema,
  updateRepoInputSchema,
  type ProjectDto,
  type ProjectRepoDto,
  type RepoRole,
} from '@devpod/shared';
import { z } from 'zod';
import { api, ApiError } from '../api.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { DeployAppModal } from './DeployAppModal.js';
import { isMissingRepoError, MissingRepoPrompt, type NewRepoChoice } from './MissingRepoPrompt.js';
import { useGithubTokens } from '../hooks/useGithub.js';
import { tokenInput } from '../newProject.js';
import { Field, inputClass } from './Field.js';
import { RepoField, TokenField } from './GithubFields.js';
import { RoleSelect, roleLabels } from './NewProjectForm.js';
import { repoLabel } from './ProjectList.js';

const MAX_EXTRA_REPOS = 5;

const statusText: Record<ProjectRepoDto['status'], [string, string]> = {
  creating: ['Clonando…', 'text-amber-300'],
  ready: ['Listo', 'text-emerald-400'],
  error: ['Error', 'text-red-400'],
};

const reposUrl = (project: ProjectDto, repoId?: string) =>
  `/api/projects/${encodeURIComponent(project.id)}/repos${repoId ? `/${encodeURIComponent(repoId)}` : ''}`;

const message = (error: unknown) =>
  error instanceof ApiError
    ? error.message
    : 'No se pudo contactar al servidor. Revisa tu conexión.';

/** First Spanish message per field of a zod error. */
function fieldErrors(error: z.ZodError): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const issue of error.issues) {
    const field = issue.path.map(String).join('.');
    errors[field] ??= issue.message;
  }
  return errors;
}

/**
 * The repos of the project (F5), each in its own folder side by side (F18). The first one
 * cannot be removed; the extra ones are added, edited and removed here.
 */
export function ProjectRepos(props: {
  project: ProjectDto;
  onChanged: () => void;
  /** Admins can create the Coolify app of a repo (F20). */
  isAdmin?: boolean;
}) {
  const { project } = props;
  const [adding, setAdding] = useState(false);
  const extras = project.repos.filter((repo) => !repo.principal);

  return (
    <section aria-labelledby="repos-title" className="space-y-3">
      <div>
        <h3 id="repos-title" className="font-semibold">
          Repos
        </h3>
        <p className="mt-1 text-sm text-zinc-500">
          Claude ve todos los repos juntos, con el mismo chat y las mismas specs. Cada repo
          adicional vive en su carpeta dentro del proyecto y se publica por separado.
        </p>
      </div>
      <ul className="space-y-2">
        {project.repos.map((repo) => (
          <RepoRow
            key={repo.id}
            project={project}
            repo={repo}
            onChanged={props.onChanged}
            isAdmin={props.isAdmin === true}
          />
        ))}
      </ul>
      {project.status === 'ready' &&
        extras.length < MAX_EXTRA_REPOS &&
        (adding ? (
          <AddRepoForm
            project={project}
            onAdded={() => {
              setAdding(false);
              props.onChanged();
            }}
            onCancel={() => setAdding(false)}
          />
        ) : (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="w-full rounded-xl px-3 py-3 text-sm text-emerald-400 ring-1 ring-zinc-800 hover:bg-zinc-900 lg:py-2"
          >
            + Agregar repo
          </button>
        ))}
    </section>
  );
}

function RepoRow(props: {
  project: ProjectDto;
  repo: ProjectRepoDto;
  onChanged: () => void;
  isAdmin: boolean;
}) {
  const { project, repo } = props;
  const [deploying, setDeploying] = useState(false);
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [label, color] = statusText[repo.status];

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await api(reposUrl(project, repo.id), z.unknown(), { method: 'DELETE' });
      setRemoving(false);
      props.onChanged();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="rounded-xl bg-zinc-900 p-3 ring-1 ring-zinc-800">
      <div className="flex min-w-0 items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate font-mono text-sm text-zinc-200">{repoLabel(repo.repoUrl)}</p>
          <p className="mt-0.5 text-xs text-zinc-500">
            {repo.path === '' ? 'Carpeta del proyecto' : `Carpeta ${repo.path}/`}
            {repo.principal ? ' · primer repo' : ''} · {roleLabels[repo.role]} · rama{' '}
            <span className="font-mono">{repo.previewBranch}</span>
            {repo.coolifyAppUuid && (
              <>
                {' '}
                · Coolify <span className="font-mono">{repo.coolifyAppUuid}</span>
              </>
            )}
          </p>
          {!repo.principal && (
            <p className={`mt-0.5 text-xs ${color}`} aria-live="polite">
              {label}
            </p>
          )}
          {repo.status === 'error' && repo.statusDetail && (
            <p className="mt-1 line-clamp-3 text-xs break-words text-red-400/90">
              {repo.statusDetail}
            </p>
          )}
        </div>
        {!repo.principal && repo.status !== 'creating' && project.status === 'ready' && (
          <div className="flex shrink-0 gap-1">
            {repo.status === 'ready' && (
              <button
                type="button"
                onClick={() => setEditing((v) => !v)}
                aria-expanded={editing}
                className="rounded-lg px-2 py-1 text-sm text-zinc-300 hover:bg-zinc-800"
              >
                Editar
              </button>
            )}
            <button
              type="button"
              onClick={() => setRemoving(true)}
              className="rounded-lg px-2 py-1 text-sm text-red-300 hover:bg-zinc-800"
            >
              Quitar
            </button>
          </div>
        )}
      </div>
      {repo.principal && (
        <p className="mt-2 text-xs text-zinc-500">
          Su rama, su app de Coolify y su token se cambian en el formulario de arriba.
        </p>
      )}
      {editing && (
        <EditRepoForm
          project={project}
          repo={repo}
          onSaved={() => {
            setEditing(false);
            props.onChanged();
          }}
        />
      )}
      {props.isAdmin &&
        repo.coolifyAppUuid === null &&
        repo.status === 'ready' &&
        project.status === 'ready' && (
          <div className="mt-2">
            <button
              type="button"
              onClick={() => setDeploying(true)}
              className="rounded-lg px-2 py-1 text-sm text-emerald-300 ring-1 ring-zinc-800 hover:bg-zinc-800"
            >
              Crear app en Coolify
            </button>
          </div>
        )}
      {deploying && (
        <DeployAppModal
          project={project}
          repo={repo}
          onClose={() => setDeploying(false)}
          onCreated={props.onChanged}
        />
      )}
      {removing && (
        <ConfirmDialog
          title={`¿Quitar ${repoLabel(repo.repoUrl)}?`}
          confirmLabel="Quitar"
          busyLabel="Quitando…"
          busy={busy}
          error={error}
          onConfirm={() => void remove()}
          onCancel={() => {
            setRemoving(false);
            setError(null);
          }}
        >
          <p>
            Claude deja de verlo y se borra su token. Su carpeta se mueve a la papelera del
            servidor: lo que no hayas publicado queda ahí, pero ya no desde DevPod.
          </p>
        </ConfirmDialog>
      )}
    </li>
  );
}

function EditRepoForm(props: { project: ProjectDto; repo: ProjectRepoDto; onSaved: () => void }) {
  const { project, repo } = props;
  const uid = useId();
  const [role, setRole] = useState<RepoRole>(repo.role);
  const [previewBranch, setPreviewBranch] = useState(repo.previewBranch);
  const [coolify, setCoolify] = useState(repo.coolifyAppUuid ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setFormError(null);
    const input: Record<string, unknown> = {};
    if (role !== repo.role) input['role'] = role;
    if (previewBranch.trim() !== repo.previewBranch) input['previewBranch'] = previewBranch;
    if (coolify.trim() !== (repo.coolifyAppUuid ?? '')) {
      input['coolifyAppUuid'] = coolify.trim() === '' ? null : coolify;
    }
    if (Object.keys(input).length === 0) {
      setFormError('No hay cambios que guardar.');
      return;
    }
    const checked = updateRepoInputSchema.safeParse(input);
    if (!checked.success) {
      setErrors(fieldErrors(checked.error));
      return;
    }
    setBusy(true);
    try {
      await api(reposUrl(project, repo.id), projectRepoDtoSchema, { method: 'PATCH', body: input });
      props.onSaved();
    } catch (error) {
      setBusy(false);
      if (error instanceof ApiError && error.field) setErrors({ [error.field]: error.message });
      else setFormError(message(error));
    }
  }

  return (
    <form onSubmit={submit} noValidate className="mt-3 space-y-4 border-t border-zinc-800 pt-3">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id={`${uid}-role`} label="Rol">
          <RoleSelect id={`${uid}-role`} value={role} onChange={setRole} />
        </Field>
        <Field id={`${uid}-branch`} label="Rama de preview" error={errors['previewBranch']}>
          <input
            id={`${uid}-branch`}
            value={previewBranch}
            onChange={(e) => setPreviewBranch(e.target.value)}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-invalid={errors['previewBranch'] ? true : undefined}
            className={`${inputClass} font-mono`}
          />
        </Field>
      </div>
      <Field
        id={`${uid}-coolify`}
        label="App de Coolify"
        optional
        error={errors['coolifyAppUuid']}
        hint="UUID de la app que despliega la preview de este repo. Vacío la desvincula."
      >
        <input
          id={`${uid}-coolify`}
          value={coolify}
          onChange={(e) => setCoolify(e.target.value)}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={64}
          className={`${inputClass} font-mono`}
        />
      </Field>
      {formError && (
        <p role="alert" className="text-sm text-red-300">
          {formError}
        </p>
      )}
      <div className="flex justify-end">
        <button
          type="submit"
          disabled={busy}
          className="rounded-xl bg-zinc-100 px-4 py-2.5 text-sm font-medium text-zinc-900 disabled:opacity-60"
        >
          {busy ? 'Guardando…' : 'Guardar repo'}
        </button>
      </div>
    </form>
  );
}

function AddRepoForm(props: { project: ProjectDto; onAdded: () => void; onCancel: () => void }) {
  const uid = useId();
  const tokens = useGithubTokens();
  const id = (field: string) => `${uid}-${field}`;
  const [values, setValues] = useState({
    repoUrl: '',
    folder: '',
    role: 'other' as RepoRole,
    token: '',
    tokenId: '',
    previewBranch: 'preview',
    coolifyAppUuid: '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** GitHub did not find the repo: offer to create it (F21). */
  const [missing, setMissing] = useState(false);
  const set = (field: keyof typeof values) => (value: string) => {
    if (field === 'repoUrl') setMissing(false);
    setValues((v) => ({ ...v, [field]: value }));
    setErrors((e) => Object.fromEntries(Object.entries(e).filter(([key]) => key !== field)));
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void send(undefined);
  };

  async function send(create: NewRepoChoice | undefined) {
    setFormError(null);
    setMissing(false);
    const input = {
      repoUrl: values.repoUrl,
      role: values.role,
      ...(create === undefined
        ? {}
        : {
            createIfMissing: {
              private: create.private,
              ...(create.description === '' ? {} : { description: create.description }),
            },
          }),
      previewBranch: values.previewBranch,
      ...(values.folder.trim() === '' ? {} : { folder: values.folder }),
      ...tokenInput(values),
      ...(values.coolifyAppUuid.trim() === '' ? {} : { coolifyAppUuid: values.coolifyAppUuid }),
    };
    const checked = addRepoInputSchema.safeParse(input);
    if (!checked.success) {
      setErrors(fieldErrors(checked.error));
      return;
    }
    setBusy(true);
    try {
      await api(reposUrl(props.project), projectRepoDtoSchema, { method: 'POST', body: input });
      props.onAdded();
    } catch (error) {
      setBusy(false);
      if (error instanceof ApiError && isMissingRepoError(error.code, error.field)) {
        setMissing(true);
      } else if (error instanceof ApiError && error.field) {
        setErrors({ [error.field]: error.message });
      } else setFormError(message(error));
    }
  }

  const invalid = (field: string) => (errors[field] ? true : undefined);

  return (
    <form
      onSubmit={submit}
      noValidate
      aria-label="Agregar repo"
      className="space-y-4 rounded-xl p-3 ring-1 ring-zinc-700"
    >
      <TokenField
        id={id('token')}
        value={values}
        onChange={(choice) => {
          setValues((v) => ({ ...v, ...choice }));
          setErrors((e) =>
            Object.fromEntries(Object.entries(e).filter(([key]) => key !== 'token')),
          );
        }}
        tokens={tokens}
        none="El del repo principal"
        autoSelect
        error={errors['token']}
        hint="Vacío: se usa el del repo principal, si también tiene permiso de escritura en este."
      />
      <RepoField
        id={id('repoUrl')}
        value={values.repoUrl}
        onChange={set('repoUrl')}
        tokenId={values.tokenId}
        error={errors['repoUrl']}
      />
      {missing && (
        <MissingRepoPrompt
          repoUrl={values.repoUrl}
          busy={busy}
          onCreate={(choice) => void send(choice)}
          onDismiss={() => setMissing(false)}
        />
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          id={id('folder')}
          label="Carpeta"
          optional
          error={errors['folder']}
          hint="Por defecto, el nombre del repo."
        >
          <input
            id={id('folder')}
            value={values.folder}
            onChange={(e) => set('folder')(e.target.value)}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={40}
            aria-invalid={invalid('folder')}
            className={`${inputClass} font-mono`}
          />
        </Field>
        <Field id={id('role')} label="Rol">
          <RoleSelect id={id('role')} value={values.role} onChange={(role) => set('role')(role)} />
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id={id('previewBranch')} label="Rama de preview" error={errors['previewBranch']}>
          <input
            id={id('previewBranch')}
            value={values.previewBranch}
            onChange={(e) => set('previewBranch')(e.target.value)}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-invalid={invalid('previewBranch')}
            className={`${inputClass} font-mono`}
          />
        </Field>
        <Field id={id('coolifyAppUuid')} label="App de Coolify" optional>
          <input
            id={id('coolifyAppUuid')}
            value={values.coolifyAppUuid}
            onChange={(e) => set('coolifyAppUuid')(e.target.value)}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={64}
            className={`${inputClass} font-mono`}
          />
        </Field>
      </div>
      {formError && (
        <p role="alert" className="text-sm text-red-300">
          {formError}
        </p>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button
          type="button"
          onClick={props.onCancel}
          className="rounded-xl px-4 py-3 text-zinc-300 hover:bg-zinc-900 lg:py-2"
        >
          Cancelar
        </button>
        <button
          type="submit"
          disabled={busy}
          className="rounded-xl bg-emerald-500 px-5 py-3 font-medium text-emerald-950 disabled:opacity-60 lg:py-2"
        >
          {busy ? 'Verificando con GitHub…' : 'Agregar y clonar'}
        </button>
      </div>
    </form>
  );
}
