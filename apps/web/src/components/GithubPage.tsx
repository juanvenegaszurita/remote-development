import {
  githubTokenDtoSchema,
  replacedGithubTokenSchema,
  type GithubTokenDto,
  type ReplacedGithubToken,
} from '@devpod/shared';
import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { api, ApiError } from '../api.js';
import { forgetGithubRepos, TOKENS_URL } from '../hooks/useGithub.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { Field, inputClass } from './Field.js';
import { NEW_TOKEN_URL, TokenHelpButton } from './TokenHelp.js';
import { repoLabel } from './ProjectList.js';

const message = (error: unknown) =>
  error instanceof ApiError
    ? error.message
    : 'No se pudo contactar al servidor. Revisa tu conexión.';

const DAY_MS = 86_400_000;

/** When the token stops working; amber in its last two weeks. */
export function expiryText(
  expiresAt: string | null,
  now = Date.now(),
): { text: string; color: string } {
  if (expiresAt === null) return { text: 'Sin fecha de vencimiento', color: 'text-zinc-500' };
  const date = new Date(expiresAt).toLocaleDateString('es', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  const left = Date.parse(expiresAt) - now;
  if (left <= 0) return { text: `Venció el ${date}`, color: 'text-red-400' };
  return {
    text: `Vence el ${date}`,
    color: left < 14 * DAY_MS ? 'text-amber-300' : 'text-zinc-500',
  };
}

/** Each person's saved GitHub tokens (F16): the forms offer them, with the repos of each. */
export function GithubPage() {
  const [tokens, setTokens] = useState<GithubTokenDto[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => {
    forgetGithubRepos();
    setVersion((v) => v + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    api(TOKENS_URL, z.array(githubTokenDtoSchema), { signal: controller.signal }).then(
      (list) => {
        setTokens(list);
        setLoadError(null);
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setLoadError(message(error));
      },
    );
    return () => controller.abort();
  }, [version]);

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-2xl space-y-6 px-4 py-6 lg:px-6 lg:py-8">
        <div>
          <h2 className="text-lg font-semibold">Tokens de GitHub</h2>
          <p className="mt-1 text-sm text-zinc-500">
            Guárdalos una vez y, al crear un proyecto o agregar un repo, eliges el token y el repo
            de una lista, o creas uno nuevo en GitHub. Son solo tuyos; se guardan cifrados y no se
            vuelven a mostrar.
          </p>
        </div>
        {loadError && (
          <p role="alert" className="text-sm text-red-400">
            {loadError}
          </p>
        )}
        {tokens === null && !loadError ? (
          <p className="text-sm text-zinc-500" aria-busy="true">
            Cargando…
          </p>
        ) : (
          <ul
            aria-label="Tus tokens"
            className="divide-y divide-zinc-800 rounded-2xl ring-1 ring-zinc-800"
          >
            {tokens?.length === 0 && (
              <li className="p-4 text-sm text-zinc-500">Todavía no guardas tokens.</li>
            )}
            {tokens?.map((token) => (
              <TokenRow key={token.id} token={token} onChanged={reload} />
            ))}
          </ul>
        )}
        <AddToken onAdded={reload} />
      </div>
    </div>
  );
}

function TokenRow({ token, onChanged }: { token: GithubTokenDto; onChanged: () => void }) {
  const uid = useId();
  const [replacing, setReplacing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [replaced, setReplaced] = useState<ReplacedGithubToken | null>(null);
  const path = `${TOKENS_URL}/${encodeURIComponent(token.id)}`;
  const expiry = expiryText(token.expiresAt);

  async function replace(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setReplaced(
        await api(path, replacedGithubTokenSchema, { method: 'PATCH', body: { token: value } }),
      );
      setReplacing(false);
      setValue('');
      onChanged();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await api(path, z.undefined(), { method: 'DELETE' });
      onChanged();
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  }

  return (
    <li className="p-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 grow basis-full sm:basis-0">
          <p className="truncate text-sm text-zinc-100">
            {token.name}
            {token.name !== token.login && <span className="text-zinc-500"> · {token.login}</span>}
          </p>
          <p className={`text-xs ${expiry.color}`}>{expiry.text}</p>
          <p className="text-xs text-zinc-500">
            {token.projects.length === 0
              ? 'Ningún proyecto lo usa'
              : `Lo usa: ${token.projects.join(', ')}`}
          </p>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-expanded={replacing}
            onClick={() => {
              setReplacing((v) => !v);
              setError(null);
              setReplaced(null);
            }}
            className="rounded-lg px-3 py-2 text-sm text-zinc-300 hover:bg-zinc-900"
          >
            Renovar
          </button>
          <button
            type="button"
            onClick={() => {
              setRemoving(true);
              setError(null);
            }}
            className="rounded-lg px-3 py-2 text-sm text-red-300 hover:bg-red-950/40"
          >
            Quitar
          </button>
        </div>
      </div>
      {replaced && (
        <div role="status" className="mt-2 text-sm">
          <p className="text-emerald-400">Token renovado.</p>
          {replaced.failed.length > 0 && (
            <p className="mt-1 text-amber-300">
              No puede escribir en{' '}
              {replaced.failed
                .map((repo) => `${repoLabel(repo.repoUrl)} (${repo.project})`)
                .join(', ')}
              : ahí sigue el anterior.
            </p>
          )}
        </div>
      )}
      {replacing && (
        <form onSubmit={replace} noValidate className="mt-3 space-y-3">
          <Field
            id={`${uid}-value`}
            label="Token nuevo"
            error={error ?? undefined}
            hint="Reemplaza al anterior también en los proyectos que lo usan."
          >
            <input
              id={`${uid}-value`}
              type="password"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder="github_pat_…"
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${uid}-value-error` : `${uid}-value-hint`}
              className={`${inputClass} font-mono`}
            />
          </Field>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={busy || value.trim() === ''}
              className="rounded-xl bg-zinc-100 px-4 py-2.5 text-sm font-medium text-zinc-900 disabled:opacity-60"
            >
              {busy ? 'Verificando con GitHub…' : 'Renovar token'}
            </button>
          </div>
        </form>
      )}
      {removing && (
        <ConfirmDialog
          title={`¿Quitar el token ${token.name}?`}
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
            {token.projects.length === 0
              ? 'Ya no se podrá elegir al agregar un repo.'
              : `Ya no se podrá elegir. Los proyectos que lo usan (${token.projects.join(', ')}) siguen funcionando con su copia cifrada: para cortarles el acceso, revócalo en GitHub.`}
          </p>
        </ConfirmDialog>
      )}
    </li>
  );
}

function AddToken({ onAdded }: { onAdded: () => void }) {
  const uid = useId();
  const [name, setName] = useState('');
  const [token, setToken] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setErrors({});
    setFormError(null);
    setBusy(true);
    try {
      await api(TOKENS_URL, githubTokenDtoSchema, {
        method: 'POST',
        body: { token, ...(name.trim() === '' ? {} : { name }) },
      });
      setName('');
      setToken('');
      onAdded();
    } catch (error) {
      if (error instanceof ApiError && error.field) setErrors({ [error.field]: error.message });
      else setFormError(message(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={submit}
      noValidate
      aria-label="Agregar token"
      className="space-y-4 rounded-2xl p-4 ring-1 ring-zinc-800"
    >
      <h3 className="font-semibold">Agregar token</h3>
      <Field
        id={`${uid}-token`}
        label="Token de GitHub"
        error={errors['token']}
        hint={
          <>
            <a
              href={NEW_TOKEN_URL}
              target="_blank"
              rel="noreferrer"
              className="text-emerald-400 underline underline-offset-2"
            >
              Crea uno <i>fine-grained</i>
            </a>{' '}
            con los repos que quieras usar y el permiso{' '}
            <span className="text-zinc-300">Contents: lectura y escritura</span>; para crear repos
            desde DevPod, también <span className="text-zinc-300">Administration</span>.{' '}
            <TokenHelpButton>Ver los permisos mínimos</TokenHelpButton>
          </>
        }
      >
        <input
          id={`${uid}-token`}
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="github_pat_…"
          aria-invalid={errors['token'] ? true : undefined}
          aria-describedby={errors['token'] ? `${uid}-token-error` : `${uid}-token-hint`}
          className={`${inputClass} font-mono`}
        />
      </Field>
      <Field
        id={`${uid}-name`}
        label="Nombre"
        optional
        error={errors['name']}
        hint="Para reconocerlo, por ejemplo «Trabajo». Vacío: tu usuario de GitHub."
      >
        <input
          id={`${uid}-name`}
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoComplete="off"
          maxLength={60}
          aria-invalid={errors['name'] ? true : undefined}
          aria-describedby={errors['name'] ? `${uid}-name-error` : `${uid}-name-hint`}
          className={inputClass}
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
          disabled={busy || token.trim() === ''}
          className="w-full rounded-xl bg-emerald-500 px-4 py-3 font-medium text-emerald-950 disabled:opacity-50 sm:w-auto lg:py-2.5 lg:text-sm"
        >
          {busy ? 'Verificando con GitHub…' : 'Guardar token'}
        </button>
      </div>
    </form>
  );
}
