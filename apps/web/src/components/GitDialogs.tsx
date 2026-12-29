import { useState, type ReactNode } from 'react';
import {
  PROVIDER_LABELS,
  type GitBranch,
  type GitOperation,
  type GitStatus,
  type Provider,
  type ProviderStatus,
  type ProjectDto,
} from '@devpod/shared';
import { ConfirmDialog } from './ConfirmDialog.js';
import { repoName } from './PublishButton.js';

/** The dialogs of the git menu (F42): each one asks what it needs and hands back one operation. */
interface DialogProps {
  git: GitStatus;
  busy: boolean;
  error: string | null;
  onRun: (operation: GitOperation) => void;
  onCancel: () => void;
}

const field =
  'w-full rounded-xl bg-zinc-950 px-3 py-2 text-sm text-zinc-100 ring-1 ring-zinc-700 outline-none focus:ring-emerald-500';

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="mt-3 block text-xs text-zinc-400">
      {label}
      <span className="mt-1 block">{children}</span>
    </label>
  );
}

const Warning = ({ children }: { children: ReactNode }) => (
  <p className="mb-2 rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-200">{children}</p>
);

/** Small tags that say where a branch is: only on GitHub, or ahead and behind of it. */
function BranchTags({ branch }: { branch: GitBranch }) {
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-[0.6875rem] text-zinc-500">
      {!branch.local && <span>solo en GitHub</span>}
      {branch.local && !branch.remote && <span>solo aquí</span>}
      {branch.ahead !== null &&
        branch.behind !== null &&
        (branch.ahead > 0 || branch.behind > 0) && (
          <span className="tabular-nums" title="Commits de aquí que GitHub no tiene · y al revés">
            ↑{branch.ahead} ↓{branch.behind}
          </span>
        )}
    </span>
  );
}

/** Who solves the conflicts: shown only when the pod has another provider than Claude. */
export function providerChoices(
  providers: ProviderStatus[] | undefined,
): { id: Provider; label: string }[] {
  const others = (providers ?? []).filter((p) => p.id !== 'claude' && p.installed && p.configured);
  if (others.length === 0) return [];
  return [
    { id: 'claude', label: PROVIDER_LABELS.claude },
    ...others.map((p) => ({ id: p.id, label: PROVIDER_LABELS[p.id] })),
  ];
}

function ProviderField(props: {
  choices: { id: Provider; label: string }[];
  value: Provider;
  onChange: (value: Provider) => void;
}) {
  if (props.choices.length === 0) return null;
  return (
    <Field label="Si hay conflictos, los resuelve">
      <select
        value={props.value}
        onChange={(event) => props.onChange(event.target.value as Provider)}
        className={field}
      >
        {props.choices.map((choice) => (
          <option key={choice.id} value={choice.id}>
            {choice.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

/** `provider` only when it is not Claude, the default. */
const withProvider = (provider: Provider) => (provider === 'claude' ? {} : { provider });

export function SwitchDialog(props: DialogProps) {
  const others = props.git.branches.filter((branch) => !branch.current);
  const [choice, setChoice] = useState(others[0]?.name ?? '');
  return (
    <ConfirmDialog
      tone="primary"
      title="Cambiar de rama"
      confirmLabel="Cambiar"
      busyLabel="Cambiando…"
      busy={props.busy}
      error={props.error}
      confirmDisabled={choice === '' || props.git.dirty}
      onConfirm={() => props.onRun({ op: 'checkout', repo: props.git.repo, branch: choice })}
      onCancel={props.onCancel}
    >
      {props.git.dirty && (
        <Warning>
          Hay cambios sin commit. Publícalos, descártalos o guárdalos aparte antes de cambiar de
          rama.
        </Warning>
      )}
      {others.length === 0 ? (
        <p>No hay otras ramas. Crea una con «Nueva rama» o usa «Actualizar ramas».</p>
      ) : (
        <div role="radiogroup" aria-label="Rama" className="max-h-60 space-y-0.5 overflow-y-auto">
          {others.map((branch) => (
            <label
              key={branch.name}
              className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-zinc-800"
            >
              <input
                type="radio"
                name="branch"
                checked={choice === branch.name}
                onChange={() => setChoice(branch.name)}
                className="accent-emerald-500"
              />
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-zinc-200">
                {branch.name}
              </span>
              <BranchTags branch={branch} />
            </label>
          ))}
        </div>
      )}
      <p className="mt-2 text-xs text-zinc-500">
        «Cambios» sigue midiendo contra la última publicación: al cambiar de rama verás en qué se
        diferencia de ella.
      </p>
    </ConfirmDialog>
  );
}

export function CreateDialog(props: DialogProps) {
  const [name, setName] = useState('');
  const [from, setFrom] = useState('');
  const clean = name.trim();
  const valid = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(clean) && !clean.includes('..');
  return (
    <ConfirmDialog
      tone="primary"
      title="Nueva rama"
      confirmLabel="Crear y cambiar"
      busyLabel="Creando…"
      busy={props.busy}
      error={props.error}
      confirmDisabled={!valid || props.git.dirty}
      onConfirm={() =>
        props.onRun({
          op: 'checkout',
          repo: props.git.repo,
          branch: clean,
          create: true,
          ...(from === '' ? {} : { from }),
        })
      }
      onCancel={props.onCancel}
    >
      {props.git.dirty && (
        <Warning>
          Hay cambios sin commit. Publícalos, descártalos o guárdalos aparte antes de crear la rama.
        </Warning>
      )}
      <Field label="Nombre">
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="feature/mi-cambio"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          className={`${field} font-mono`}
        />
      </Field>
      <Field label="Desde">
        <select value={from} onChange={(event) => setFrom(event.target.value)} className={field}>
          <option value="">La rama actual{props.git.branch ? ` (${props.git.branch})` : ''}</option>
          {props.git.branches
            .filter((branch) => branch.local && !branch.current)
            .map((branch) => (
              <option key={branch.name} value={branch.name}>
                {branch.name}
              </option>
            ))}
          {props.git.branches
            .filter((branch) => branch.remote)
            .map((branch) => (
              <option key={`origin/${branch.name}`} value={`origin/${branch.name}`}>
                origin/{branch.name} (GitHub)
              </option>
            ))}
        </select>
      </Field>
    </ConfirmDialog>
  );
}

export function DeleteDialog(props: DialogProps) {
  const deletable = props.git.branches.filter((branch) => branch.local && !branch.current);
  const [choice, setChoice] = useState(deletable[0]?.name ?? '');
  const [force, setForce] = useState(false);
  return (
    <ConfirmDialog
      title="Borrar una rama"
      confirmLabel="Borrar"
      busyLabel="Borrando…"
      busy={props.busy}
      error={props.error}
      confirmDisabled={choice === ''}
      onConfirm={() =>
        props.onRun({
          op: 'deleteBranch',
          repo: props.git.repo,
          branch: choice,
          ...(force ? { force: true } : {}),
        })
      }
      onCancel={props.onCancel}
    >
      {deletable.length === 0 ? (
        <p>No hay otras ramas locales que borrar.</p>
      ) : (
        <>
          <p>Se borra de esta carpeta; en GitHub la rama sigue.</p>
          <Field label="Rama">
            <select
              value={choice}
              onChange={(event) => setChoice(event.target.value)}
              className={`${field} font-mono`}
            >
              {deletable.map((branch) => (
                <option key={branch.name} value={branch.name}>
                  {branch.name}
                </option>
              ))}
            </select>
          </Field>
          <label className="mt-3 flex items-start gap-2 text-xs text-zinc-300">
            <input
              type="checkbox"
              checked={force}
              onChange={(event) => setForce(event.target.checked)}
              className="mt-0.5 accent-red-500"
            />
            Borrarla aunque tenga commits que ninguna otra rama tiene
          </label>
        </>
      )}
    </ConfirmDialog>
  );
}

export function PullDialog(
  props: DialogProps & {
    project: ProjectDto;
    providers: ProviderStatus[] | undefined;
  },
) {
  const repos = props.project.repos;
  const several = repos.length > 1;
  const [scope, setScope] = useState<'one' | 'all'>('one');
  const preview = props.git.previewBranch;
  const remote = props.git.branches.filter((branch) => branch.remote).map((b) => b.name);
  const names = [...new Set([preview, ...remote])];
  const [branch, setBranch] = useState(preview);
  const [mode, setMode] = useState<'merge' | 'rebase'>('merge');
  const choices = providerChoices(props.providers);
  const [provider, setProvider] = useState<Provider>('claude');
  const all = several && scope === 'all';
  return (
    <ConfirmDialog
      tone="primary"
      title="Traer de GitHub"
      confirmLabel="Traer"
      busyLabel="Trayendo…"
      busy={props.busy}
      error={props.error}
      onConfirm={() =>
        props.onRun({
          op: 'pull',
          mode,
          ...(all ? {} : { repo: props.git.repo, branch }),
          ...withProvider(provider),
        })
      }
      onCancel={props.onCancel}
    >
      <p>
        Trae los commits nuevos de una rama de GitHub a la rama en la que estás
        {props.git.branch ? ` («${props.git.branch}»)` : ''}.
      </p>
      {several && (
        <Field label="Dónde">
          <select
            value={scope}
            onChange={(event) => setScope(event.target.value as 'one' | 'all')}
            className={field}
          >
            <option value="one">Solo en {repoName(props.git.path)}</option>
            <option value="all">En todos los repos (su rama de preview)</option>
          </select>
        </Field>
      )}
      {!all && (
        <Field label="Rama de GitHub">
          <select
            value={branch}
            onChange={(event) => setBranch(event.target.value)}
            className={`${field} font-mono`}
          >
            {names.map((name) => (
              <option key={name} value={name}>
                {name}
                {name === preview ? ' (preview)' : ''}
              </option>
            ))}
          </select>
        </Field>
      )}
      <fieldset className="mt-3">
        <legend className="text-xs text-zinc-400">Si hay commits en los dos lados</legend>
        <div role="radiogroup" aria-label="Cómo integrarlos" className="mt-1 space-y-1">
          <label className="flex cursor-pointer items-start gap-2 text-xs text-zinc-300">
            <input
              type="radio"
              name="pull-mode"
              checked={mode === 'merge'}
              onChange={() => setMode('merge')}
              className="mt-0.5 accent-emerald-500"
            />
            <span>
              <strong className="font-medium text-zinc-100">Merge</strong>: junta las dos historias
              con un commit de unión.
            </span>
          </label>
          <label className="flex cursor-pointer items-start gap-2 text-xs text-zinc-300">
            <input
              type="radio"
              name="pull-mode"
              checked={mode === 'rebase'}
              onChange={() => setMode('rebase')}
              className="mt-0.5 accent-emerald-500"
            />
            <span>
              <strong className="font-medium text-zinc-100">Rebase</strong>: pone tus commits encima
              de los de GitHub, en línea recta. Pide una carpeta sin cambios pendientes.
            </span>
          </label>
        </div>
      </fieldset>
      <ProviderField choices={choices} value={provider} onChange={setProvider} />
    </ConfirmDialog>
  );
}

export function PushDialog(props: DialogProps) {
  const [branch, setBranch] = useState(props.git.branch ?? '');
  const [force, setForce] = useState(false);
  const clean = branch.trim();
  const target = props.git.branches.find((b) => b.name === clean);
  return (
    <ConfirmDialog
      tone={force ? 'danger' : 'primary'}
      title="Subir a GitHub"
      confirmLabel={force ? 'Subir forzado' : 'Subir'}
      busyLabel="Subiendo…"
      busy={props.busy}
      error={props.error}
      confirmDisabled={clean === ''}
      onConfirm={() =>
        props.onRun({
          op: 'push',
          repo: props.git.repo,
          branch: clean,
          ...(force ? { force: true } : {}),
        })
      }
      onCancel={props.onCancel}
    >
      <p>
        Sube el último commit de esta carpeta a una rama de GitHub. Los cambios sin commit no suben:
        para eso está Publicar.
      </p>
      <Field label="Rama de GitHub">
        <input
          list="git-push-branches"
          value={branch}
          onChange={(event) => setBranch(event.target.value)}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          className={`${field} font-mono`}
        />
        <datalist id="git-push-branches">
          {props.git.branches
            .filter((b) => b.remote)
            .map((b) => (
              <option key={b.name} value={b.name} />
            ))}
        </datalist>
      </Field>
      {target?.remote === false || (clean !== '' && target === undefined) ? (
        <p className="mt-2 text-xs text-zinc-500">Esa rama no existe en GitHub: se crea.</p>
      ) : null}
      {clean === props.git.previewBranch && (
        <p className="mt-2 text-xs text-amber-200">
          Es la rama de preview: al subirla, Coolify la despliega.
        </p>
      )}
      <label className="mt-3 flex items-start gap-2 text-xs text-zinc-300">
        <input
          type="checkbox"
          checked={force}
          onChange={(event) => setForce(event.target.checked)}
          className="mt-0.5 accent-red-500"
        />
        <span>
          <strong className="font-medium text-zinc-100">Forzar</strong> (reemplaza la rama de
          GitHub, por ejemplo tras un rebase). Solo si la rama sigue como se leyó por última vez; si
          alguien subió algo después, no se pisa.
        </span>
      </label>
      {force && (
        <p className="mt-2 text-xs text-red-300">
          Los commits de GitHub que no estén aquí se pierden en esa rama.
        </p>
      )}
    </ConfirmDialog>
  );
}

export function RebaseDialog(props: DialogProps & { providers: ProviderStatus[] | undefined }) {
  const options = [
    ...props.git.branches
      .filter((branch) => branch.local && !branch.current)
      .map((branch) => ({ value: branch.name, label: branch.name })),
    ...props.git.branches
      .filter((branch) => branch.remote)
      .map((branch) => ({
        value: `origin/${branch.name}`,
        label: `origin/${branch.name} (GitHub)`,
      })),
  ];
  const preferred = `origin/${props.git.previewBranch}`;
  const [onto, setOnto] = useState(
    options.find((o) => o.value === preferred)?.value ?? options[0]?.value ?? '',
  );
  const choices = providerChoices(props.providers);
  const [provider, setProvider] = useState<Provider>('claude');
  return (
    <ConfirmDialog
      tone="primary"
      title="Rebase sobre otra rama"
      confirmLabel="Rebasar"
      busyLabel="Rebasando…"
      busy={props.busy}
      error={props.error}
      confirmDisabled={onto === '' || props.git.dirty}
      onConfirm={() =>
        props.onRun({ op: 'rebase', repo: props.git.repo, onto, ...withProvider(provider) })
      }
      onCancel={props.onCancel}
    >
      {props.git.dirty && (
        <Warning>
          Hay cambios sin commit. Publícalos, descártalos o guárdalos aparte antes de rebasar.
        </Warning>
      )}
      <p>
        Pone los commits de «{props.git.branch ?? 'esta rama'}» encima de la rama que elijas. La
        historia cambia: si ya la subiste a GitHub, después tendrás que subirla forzada.
      </p>
      {options.length === 0 ? (
        <p className="mt-2">No hay otras ramas. Usa «Actualizar ramas» para leer las de GitHub.</p>
      ) : (
        <Field label="Encima de">
          <select
            value={onto}
            onChange={(event) => setOnto(event.target.value)}
            className={`${field} font-mono`}
          >
            {options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </Field>
      )}
      <ProviderField choices={choices} value={provider} onChange={setProvider} />
    </ConfirmDialog>
  );
}

export function UndoDialog(props: DialogProps) {
  return (
    <ConfirmDialog
      title="Deshacer el último commit"
      confirmLabel="Deshacer commit"
      busyLabel="Deshaciendo…"
      busy={props.busy}
      error={props.error}
      onConfirm={() => props.onRun({ op: 'undoCommit', repo: props.git.repo })}
      onCancel={props.onCancel}
    >
      El último commit vuelve a ser cambios pendientes: no se pierde nada de su contenido. Solo vale
      para un commit que todavía no está en GitHub.
    </ConfirmDialog>
  );
}
