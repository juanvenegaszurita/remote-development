import { useId, useState } from 'react';

/** What the person chose for the repo that does not exist yet (F21). */
export interface NewRepoChoice {
  private: boolean;
  description: string;
}

/** `owner/name` of a GitHub link, for the question; the link as typed if it is not one. */
export function repoNameOf(repoUrl: string): string {
  const match = /github\.com\/([^/\s]+)\/([^/\s?#]+?)(?:\.git)?\/?$/i.exec(repoUrl.trim());
  return match ? `${match[1]}/${match[2]}` : repoUrl.trim();
}

/** The field errors that mean "GitHub does not have that repo": the form may offer to create it. */
export const isMissingRepoError = (code: string, field: string | undefined): field is string =>
  code === 'repo_not_found' && field !== undefined && /^(repos\.\d+\.)?repoUrl$/.test(field);

/**
 * Shown under a repo link GitHub does not find (F21). Nothing is created until the person
 * chooses: a typo in a link must not make a repo. It can also be a repo that exists but that the
 * token cannot see; then GitHub refuses the name and the form says so.
 */
export function MissingRepoPrompt(props: {
  repoUrl: string;
  busy: boolean;
  onCreate: (choice: NewRepoChoice) => void;
  onDismiss: () => void;
}) {
  const uid = useId();
  const [isPrivate, setIsPrivate] = useState(true);
  const [description, setDescription] = useState('');
  const name = repoNameOf(props.repoUrl);

  return (
    <div
      role="group"
      aria-labelledby={`${uid}-title`}
      className="space-y-3 rounded-xl bg-amber-950/30 p-3 ring-1 ring-amber-500/30"
    >
      <p id={`${uid}-title`} className="text-sm text-amber-100">
        <span className="font-mono">{name}</span> no existe en GitHub, o este token no lo ve.
        ¿Quieres crearlo ahora?
      </p>
      <fieldset className="flex flex-wrap gap-4 text-sm text-zinc-300">
        <legend className="sr-only">Visibilidad del repo nuevo</legend>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name={`${uid}-visibility`}
            checked={isPrivate}
            onChange={() => setIsPrivate(true)}
          />
          Privado
        </label>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name={`${uid}-visibility`}
            checked={!isPrivate}
            onChange={() => setIsPrivate(false)}
          />
          Público
        </label>
      </fieldset>
      <label className="block text-sm text-zinc-300">
        Descripción <span className="text-xs text-zinc-500">Opcional</span>
        <input
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          maxLength={350}
          autoComplete="off"
          className="mt-1 w-full rounded-lg bg-zinc-900 px-3 py-2 text-base text-zinc-100 ring-1 ring-zinc-800 focus:ring-emerald-500 focus:outline-none lg:text-sm"
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={props.busy}
          onClick={() => props.onCreate({ private: isPrivate, description: description.trim() })}
          className="rounded-xl bg-emerald-500/20 px-4 py-2 text-sm font-medium text-emerald-200 ring-1 ring-emerald-500/40 hover:bg-emerald-500/30 disabled:opacity-50"
        >
          {props.busy ? 'Creando…' : 'Crear el repo y continuar'}
        </button>
        <button
          type="button"
          disabled={props.busy}
          onClick={props.onDismiss}
          className="rounded-xl px-4 py-2 text-sm text-zinc-300 ring-1 ring-zinc-800 hover:bg-zinc-900 disabled:opacity-50"
        >
          No, corregir el link
        </button>
      </div>
    </div>
  );
}
