import { useId, useState, type FormEvent } from 'react';
import { projectDtoSchema, type ProjectDto } from '@devpod/shared';
import { api, ApiError } from '../api.js';
import {
  EDIT_FIELDS,
  editValuesOf,
  isEditField,
  projectChanges,
  type EditFieldErrors,
  type EditProjectField,
  type EditProjectValues,
} from '../editProject.js';
import { Icon } from './Icon.js';
import { repoLabel } from './ProjectList.js';
import { useGithubTokens } from '../hooks/useGithub.js';
import { Field, inputClass } from './Field.js';
import { TokenField } from './GithubFields.js';
import { modes, RoleSelect } from './NewProjectForm.js';
import { ProjectContext } from './ProjectContext.js';
import { ProjectRepos } from './ProjectRepos.js';
import { canManage } from './ProjectMembers.js';

/** Settings of a ready project: the same fields as the new-project form, minus the repo. */
export function EditProjectForm(props: {
  project: ProjectDto;
  onSaved: (project: ProjectDto) => void;
  onCancel: () => void;
  /** A repo of the workspace was added, edited or removed: reload the projects. */
  onReposChanged?: () => void;
  /** Admins create the Coolify app of a repo from the repos list (F20). */
  isAdmin?: boolean;
}) {
  const { project } = props;
  const [values, setValues] = useState<EditProjectValues>(() => editValuesOf(project));
  const [errors, setErrors] = useState<EditFieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const tokens = useGithubTokens();
  const uid = useId();
  const id = (field: EditProjectField) => `${uid}-${field}`;

  const set = (field: EditProjectField) => (value: string) => {
    setValues((v) => ({ ...v, [field]: value }));
    setErrors((e) => ({ ...e, [field]: undefined }));
    setFormError(null);
  };

  const showErrors = (fieldErrors: EditFieldErrors) => {
    setErrors(fieldErrors);
    const first = EDIT_FIELDS.find((f) => fieldErrors[f]);
    if (first) requestAnimationFrame(() => document.getElementById(id(first))?.focus());
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    setFormError(null);
    const changes = projectChanges(project, values);
    if (changes.ok === 'unchanged') {
      setFormError('No hay cambios que guardar.');
      return;
    }
    if (!changes.ok) {
      showErrors(changes.errors);
      return;
    }
    setBusy(true);
    try {
      const saved = await api(`/api/projects/${encodeURIComponent(project.id)}`, projectDtoSchema, {
        method: 'PATCH',
        body: changes.input,
      });
      props.onSaved(saved);
    } catch (error) {
      setBusy(false);
      if (error instanceof ApiError && isEditField(error.field)) {
        showErrors({ [error.field]: error.message });
      } else {
        setFormError(
          error instanceof ApiError
            ? error.message
            : 'No se pudo contactar al servidor. Revisa tu conexión.',
        );
      }
    }
  }

  const describedBy = (field: EditProjectField, hasHint = false) =>
    errors[field] ? `${id(field)}-error` : hasHint ? `${id(field)}-hint` : undefined;
  const checkingToken = busy && (values.tokenId !== '' || values.token.trim() !== '');

  return (
    <div className="space-y-10">
      <form onSubmit={submit} noValidate className="space-y-5">
        <Field
          id={id('name')}
          label="Nombre"
          error={errors.name}
          hint="Solo cambia cómo se ve: la carpeta del servidor no se mueve."
        >
          <input
            id={id('name')}
            value={values.name}
            onChange={(e) => set('name')(e.target.value)}
            autoComplete="off"
            maxLength={100}
            aria-invalid={errors.name ? true : undefined}
            aria-describedby={describedBy('name', true)}
            className={inputClass}
          />
        </Field>

        <div>
          <p className="mb-1.5 text-sm text-zinc-300">Repo de GitHub</p>
          <p className="truncate rounded-xl bg-zinc-900/50 px-3 py-3 font-mono text-sm text-zinc-400 ring-1 ring-zinc-800 lg:py-2.5">
            {repoLabel(project.repoUrl)}
          </p>
          <p className="mt-1.5 text-sm text-zinc-500">
            El repo no se cambia: para usar otro, crea un proyecto nuevo.
          </p>
        </div>

        <Field id={id('repoRole')} label="Rol del repo">
          <RoleSelect
            id={id('repoRole')}
            value={values.repoRole}
            onChange={(role) => set('repoRole')(role)}
          />
        </Field>

        <TokenField
          id={id('token')}
          label="Token de GitHub nuevo"
          value={values}
          onChange={(choice) => {
            set('tokenId')(choice.tokenId);
            set('token')(choice.token);
          }}
          tokens={tokens}
          none="Seguir con el actual"
          error={errors.token}
          hint="Déjalo vacío para seguir usando el guardado. Si escribes uno, se verifica con GitHub antes de reemplazarlo."
        />

        <fieldset>
          <legend className="mb-1.5 text-sm text-zinc-300">Modo de trabajo</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {modes.map((mode) => (
              <label
                key={mode.id}
                className="flex cursor-pointer gap-3 rounded-xl bg-zinc-900 p-3 ring-1 ring-zinc-800 has-checked:ring-2 has-checked:ring-emerald-500 has-focus-visible:ring-2 has-focus-visible:ring-zinc-400"
              >
                <input
                  type="radio"
                  name={`${uid}-mode`}
                  value={mode.id}
                  checked={values.workflowMode === mode.id}
                  onChange={() => set('workflowMode')(mode.id)}
                  className="mt-1 accent-emerald-500"
                />
                <span>
                  <span className="block font-medium">{mode.title}</span>
                  <span className="block text-sm text-zinc-500">{mode.text}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <Field
          id={id('coolifyAppUuid')}
          label="App de Coolify"
          optional
          error={errors.coolifyAppUuid}
          hint="UUID de la app que despliega la preview. Vacío desvincula la app."
        >
          <input
            id={id('coolifyAppUuid')}
            value={values.coolifyAppUuid}
            onChange={(e) => set('coolifyAppUuid')(e.target.value)}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            maxLength={64}
            aria-invalid={errors.coolifyAppUuid ? true : undefined}
            aria-describedby={describedBy('coolifyAppUuid', true)}
            className={`${inputClass} font-mono`}
          />
        </Field>

        <Field
          id={id('previewBranch')}
          label="Rama de preview"
          error={errors.previewBranch}
          hint="Publicar empuja a esta rama, y Coolify despliega desde ella."
        >
          <input
            id={id('previewBranch')}
            value={values.previewBranch}
            onChange={(e) => set('previewBranch')(e.target.value)}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            aria-invalid={errors.previewBranch ? true : undefined}
            aria-describedby={describedBy('previewBranch', true)}
            className={`${inputClass} font-mono`}
          />
        </Field>

        {formError && (
          <p
            role="alert"
            className="rounded-xl bg-red-500/10 p-3 text-sm text-red-300 ring-1 ring-red-500/30"
          >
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
            {checkingToken ? 'Verificando con GitHub…' : busy ? 'Guardando…' : 'Guardar cambios'}
          </button>
        </div>
        <p aria-live="polite" className="sr-only">
          {checkingToken ? 'Verificando el token con GitHub' : busy ? 'Guardando' : ''}
        </p>
      </form>
      <ProjectContext projectId={project.id} />
      <ProjectRepos
        project={project}
        onChanged={() => props.onReposChanged?.()}
        isAdmin={props.isAdmin === true}
      />
    </div>
  );
}

/** Opens the edit form; only ready projects can be edited. */
export function EditProjectButton(props: {
  project: ProjectDto;
  onClick: () => void;
  className?: string | undefined;
}) {
  if (props.project.status !== 'ready' || !canManage(props.project)) return null;
  return (
    <button
      type="button"
      onClick={props.onClick}
      aria-label="Editar proyecto"
      title="Editar proyecto"
      className={
        props.className ??
        'grid size-9 place-items-center rounded-lg text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100'
      }
    >
      <Icon name="edit" className="size-5" />
    </button>
  );
}
