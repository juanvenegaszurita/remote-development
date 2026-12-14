import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  projectDtoSchema,
  type ProjectDto,
  type RepoRole,
  type WorkflowMode,
} from '@devpod/shared';
import { api, ApiError } from '../api.js';
import {
  emptyExtraRepo,
  emptyNewProject,
  isField,
  type ExtraRepoValues,
  validateNewProject,
  type FieldErrors,
  type NewProjectField,
  type NewProjectValues,
} from '../newProject.js';

const TOKEN_URL = 'https://github.com/settings/personal-access-tokens/new';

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

export const modes: { id: WorkflowMode; title: string; text: string }[] = [
  { id: 'chat', title: 'Chat', text: 'Le pides cambios a Claude en una conversación.' },
  {
    id: 'spec',
    title: 'Spec-Driven',
    text: 'Spec Kit por fases: especificación, plan, tareas e implementación.',
  },
];

export const roleLabels: Record<RepoRole, string> = {
  frontend: 'Frontend',
  backend: 'Backend',
  other: 'Otro',
};

/** The role of a repo: a label for Claude and for the screens. */
export function RoleSelect(props: {
  id: string;
  value: RepoRole;
  onChange: (role: RepoRole) => void;
}) {
  return (
    <select
      id={props.id}
      value={props.value}
      onChange={(e) => props.onChange(e.target.value as RepoRole)}
      className={`${inputClass} appearance-none`}
    >
      {(Object.keys(roleLabels) as RepoRole[]).map((role) => (
        <option key={role} value={role}>
          {roleLabels[role]}
        </option>
      ))}
    </select>
  );
}

const MAX_EXTRA_REPOS = 5;

export function NewProjectForm(props: {
  onCreated: (project: ProjectDto) => void;
  onCancel?: () => void;
}) {
  const [values, setValues] = useState<NewProjectValues>(emptyNewProject);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const uid = useId();
  const id = (field: NewProjectField) => `${uid}-${field}`;

  const set = (field: NewProjectField) => (value: string) => {
    setValues((v) => ({ ...v, [field]: value }));
    setErrors((e) => ({ ...e, [field]: undefined }));
  };

  const extraId = (index: number, field: keyof ExtraRepoValues) => `${uid}-repos-${index}-${field}`;
  const setExtra = (index: number, field: keyof ExtraRepoValues) => (value: string) => {
    setValues((v) => ({
      ...v,
      repos: v.repos.map((repo, i) => (i === index ? { ...repo, [field]: value } : repo)),
    }));
    setErrors((e) => ({ ...e, [`repos.${index}.${field}`]: undefined }));
  };
  const addExtra = () => setValues((v) => ({ ...v, repos: [...v.repos, { ...emptyExtraRepo }] }));
  const removeExtra = (index: number) => {
    setValues((v) => ({ ...v, repos: v.repos.filter((_, i) => i !== index) }));
    // Errors of the rows below shift with them: start clean.
    setErrors((e) =>
      Object.fromEntries(Object.entries(e).filter(([key]) => !key.startsWith('repos.'))),
    );
  };

  const focusFirstError = (fieldErrors: FieldErrors) => {
    const order = [
      ...(Object.keys(emptyNewProject) as string[]).filter((f) => f !== 'repos'),
      ...values.repos.flatMap((_, i) =>
        (['repoUrl', 'folder', 'role', 'token'] as const).map((f) => `repos.${i}.${f}`),
      ),
    ];
    const first = order.find((f) => fieldErrors[f]);
    if (!first) return;
    if (first === 'previewBranch') form.current?.querySelector('details')?.setAttribute('open', '');
    const nested = /^repos\.(\d+)\.(\w+)$/.exec(first);
    const target = nested
      ? extraId(Number(nested[1]), nested[2] as keyof ExtraRepoValues)
      : `${uid}-${first}`;
    requestAnimationFrame(() => document.getElementById(target)?.focus());
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    setFormError(null);
    const checked = validateNewProject(values);
    if (!checked.ok) {
      setErrors(checked.errors);
      focusFirstError(checked.errors);
      return;
    }
    setBusy(true);
    try {
      const project = await api('/api/projects', projectDtoSchema, {
        method: 'POST',
        body: checked.input,
      });
      props.onCreated(project);
    } catch (error) {
      setBusy(false);
      if (error instanceof ApiError && isField(error.field)) {
        const fieldErrors = { [error.field]: error.message };
        setErrors(fieldErrors);
        focusFirstError(fieldErrors);
      } else {
        setFormError(
          error instanceof ApiError
            ? error.message
            : 'No se pudo contactar al servidor. Revisa tu conexión.',
        );
      }
    }
  }

  const describedBy = (field: NewProjectField, hasHint = false) =>
    errors[field] ? `${id(field)}-error` : hasHint ? `${id(field)}-hint` : undefined;

  return (
    <form ref={form} onSubmit={submit} noValidate className="space-y-5">
      <Field id={id('name')} label="Nombre" error={errors.name}>
        <input
          id={id('name')}
          value={values.name}
          onChange={(e) => set('name')(e.target.value)}
          autoComplete="off"
          enterKeyHint="next"
          placeholder="Tienda online"
          maxLength={100}
          aria-invalid={errors.name ? true : undefined}
          aria-describedby={describedBy('name')}
          className={inputClass}
        />
      </Field>

      <Field
        id={id('repoUrl')}
        label="Repo de GitHub"
        error={errors.repoUrl}
        hint="Link HTTPS del repo. El repo puede estar vacío."
      >
        <input
          id={id('repoUrl')}
          type="url"
          inputMode="url"
          value={values.repoUrl}
          onChange={(e) => set('repoUrl')(e.target.value)}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="next"
          placeholder="https://github.com/usuario/repo"
          aria-invalid={errors.repoUrl ? true : undefined}
          aria-describedby={describedBy('repoUrl', true)}
          className={`${inputClass} font-mono`}
        />
      </Field>

      <Field
        id={id('token')}
        label="Token de GitHub"
        error={errors.token}
        hint={
          <>
            Token <i>fine-grained</i> solo para este repo, con permiso{' '}
            <span className="text-zinc-300">Contents: lectura y escritura</span>. Se guarda cifrado
            y no se vuelve a mostrar.{' '}
            <a
              href={TOKEN_URL}
              target="_blank"
              rel="noreferrer"
              className="text-emerald-400 underline underline-offset-2"
            >
              Crear token
            </a>
          </>
        }
      >
        <input
          id={id('token')}
          type="password"
          value={values.token}
          onChange={(e) => set('token')(e.target.value)}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="next"
          placeholder="github_pat_…"
          aria-invalid={errors.token ? true : undefined}
          aria-describedby={describedBy('token', true)}
          className={`${inputClass} font-mono`}
        />
      </Field>

      <Field
        id={id('repoRole')}
        label="Rol del repo"
        hint="Le dice a Claude qué es este repo cuando el proyecto tiene varios."
      >
        <RoleSelect
          id={id('repoRole')}
          value={values.repoRole}
          onChange={(role) => set('repoRole')(role)}
        />
      </Field>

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

      <fieldset className="space-y-3">
        <legend className="mb-1.5 text-sm text-zinc-300">
          Otros repos del proyecto <span className="text-xs text-zinc-500">Opcional</span>
        </legend>
        <p className="text-sm text-zinc-500">
          Por ejemplo el front y el backend: Claude los ve juntos, con el mismo chat y las mismas
          specs. Cada uno se clona en su carpeta dentro del proyecto.
        </p>
        {values.repos.map((repo, index) => (
          <ExtraRepoFields
            key={index}
            index={index}
            repo={repo}
            errors={errors}
            id={(field) => extraId(index, field)}
            set={(field) => setExtra(index, field)}
            onRemove={() => removeExtra(index)}
          />
        ))}
        {values.repos.length < MAX_EXTRA_REPOS && (
          <button
            type="button"
            onClick={addExtra}
            className="w-full rounded-xl px-3 py-3 text-sm text-emerald-400 ring-1 ring-zinc-800 hover:bg-zinc-900 lg:py-2"
          >
            + Agregar otro repo
          </button>
        )}
      </fieldset>

      <Field
        id={id('coolifyAppUuid')}
        label="App de Coolify"
        optional
        error={errors.coolifyAppUuid}
        hint="UUID de la app que despliega la preview. Puedes agregarlo después."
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

      <details className="group rounded-xl ring-1 ring-zinc-800">
        <summary className="cursor-pointer list-none px-3 py-3 text-sm text-zinc-400 select-none group-open:border-b group-open:border-zinc-800">
          Opciones avanzadas
        </summary>
        <div className="p-3">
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
        </div>
      </details>

      {formError && (
        <p
          role="alert"
          className="rounded-xl bg-red-500/10 p-3 text-sm text-red-300 ring-1 ring-red-500/30"
        >
          {formError}
        </p>
      )}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        {props.onCancel && (
          <button
            type="button"
            onClick={props.onCancel}
            className="rounded-xl px-4 py-3 text-zinc-300 hover:bg-zinc-900 lg:py-2"
          >
            Cancelar
          </button>
        )}
        <button
          type="submit"
          disabled={busy}
          className="rounded-xl bg-emerald-500 px-5 py-3 font-medium text-emerald-950 disabled:opacity-60 lg:py-2"
        >
          {busy ? 'Verificando con GitHub…' : 'Crear proyecto'}
        </button>
      </div>
      <p aria-live="polite" className="sr-only">
        {busy ? 'Verificando el token con GitHub' : ''}
      </p>
    </form>
  );
}

/** One extra repo of the new project: link, folder, role and (optionally) its own token. */
function ExtraRepoFields(props: {
  index: number;
  repo: ExtraRepoValues;
  errors: FieldErrors;
  id: (field: keyof ExtraRepoValues) => string;
  set: (field: keyof ExtraRepoValues) => (value: string) => void;
  onRemove: () => void;
}) {
  const { repo, errors, id, set, index } = props;
  const error = (field: keyof ExtraRepoValues) => errors[`repos.${index}.${field}`];
  const describedBy = (field: keyof ExtraRepoValues) =>
    error(field) ? `${id(field)}-error` : `${id(field)}-hint`;
  return (
    <div className="space-y-4 rounded-xl p-3 ring-1 ring-zinc-800">
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium text-zinc-300">Repo {index + 2}</span>
        <button
          type="button"
          onClick={props.onRemove}
          className="rounded-lg px-2 py-1 text-sm text-zinc-400 hover:bg-zinc-900"
        >
          Quitar
        </button>
      </div>
      <Field id={id('repoUrl')} label="Repo de GitHub" error={error('repoUrl')}>
        <input
          id={id('repoUrl')}
          type="url"
          inputMode="url"
          value={repo.repoUrl}
          onChange={(e) => set('repoUrl')(e.target.value)}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="https://github.com/usuario/web"
          aria-invalid={error('repoUrl') ? true : undefined}
          aria-describedby={error('repoUrl') ? `${id('repoUrl')}-error` : undefined}
          className={`${inputClass} font-mono`}
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          id={id('folder')}
          label="Carpeta"
          optional
          error={error('folder')}
          hint="Por defecto, el nombre del repo."
        >
          <input
            id={id('folder')}
            value={repo.folder}
            onChange={(e) => set('folder')(e.target.value)}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            placeholder="web"
            maxLength={40}
            aria-invalid={error('folder') ? true : undefined}
            aria-describedby={describedBy('folder')}
            className={`${inputClass} font-mono`}
          />
        </Field>
        <Field id={id('role')} label="Rol" error={error('role')}>
          <RoleSelect id={id('role')} value={repo.role} onChange={(role) => set('role')(role)} />
        </Field>
      </div>
      <Field
        id={id('token')}
        label="Token de GitHub"
        optional
        error={error('token')}
        hint="Vacío: se usa el token del primer repo, si también tiene permiso en este."
      >
        <input
          id={id('token')}
          type="password"
          value={repo.token}
          onChange={(e) => set('token')(e.target.value)}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="github_pat_…"
          aria-invalid={error('token') ? true : undefined}
          aria-describedby={describedBy('token')}
          className={`${inputClass} font-mono`}
        />
      </Field>
    </div>
  );
}
