import type { GithubRepoOption, GithubTokenDto } from '@devpod/shared';
import { useEffect, useState, type ReactNode } from 'react';
import { useGithubRepos } from '../hooks/useGithub.js';
import { Field, inputClass } from './Field.js';

export const NEW_TOKEN_URL = 'https://github.com/settings/personal-access-tokens/new';

export interface TokenChoice {
  /** A saved token; empty: `token`, or none. */
  tokenId: string;
  token: string;
}

/** The token of a repo: one of the saved ones (F16) or one pasted only for it. */
export function TokenField(props: {
  id: string;
  label?: string;
  value: TokenChoice;
  onChange: (value: TokenChoice) => void;
  /** null while they load. */
  tokens: GithubTokenDto[] | null;
  /** The choice of bringing no token, when there is one: "El del primer repo". */
  none?: string;
  /** Starts with the first saved token. */
  autoSelect?: boolean;
  error?: string | undefined;
  /** Under the box to paste a token. */
  hint: ReactNode;
}) {
  const { id, value, onChange, tokens, none, error } = props;
  const [pasting, setPasting] = useState(false);
  const saved = tokens ?? [];

  useEffect(() => {
    const first = tokens?.[0];
    if (props.autoSelect && first && value.tokenId === '' && value.token === '') {
      onChange({ tokenId: first.id, token: '' });
    }
    // Only when the list arrives: afterwards the person chooses.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tokens]);

  const source =
    value.tokenId !== ''
      ? value.tokenId
      : pasting || value.token !== '' || none === undefined
        ? 'paste'
        : 'none';
  const showBox = saved.length === 0 || source === 'paste';
  const describedBy = error ? `${id}-error` : showBox ? `${id}-hint` : undefined;

  return (
    <Field
      // The error goes to whichever control is the token.
      id={id}
      label={props.label ?? 'Token de GitHub'}
      optional={none !== undefined}
      error={error}
      hint={showBox ? props.hint : undefined}
    >
      <div className="space-y-2">
        {saved.length > 0 && (
          <select
            id={showBox ? `${id}-source` : id}
            aria-label={showBox ? 'De dónde sale el token' : undefined}
            value={source}
            onChange={(e) => {
              const next = e.target.value;
              setPasting(next === 'paste');
              onChange({ tokenId: next === 'paste' || next === 'none' ? '' : next, token: '' });
            }}
            aria-invalid={error && !showBox ? true : undefined}
            aria-describedby={showBox ? undefined : describedBy}
            className={`${inputClass} appearance-none`}
          >
            {none !== undefined && <option value="none">{none}</option>}
            {saved.map((token) => (
              <option key={token.id} value={token.id}>
                {token.name === token.login ? token.name : `${token.name} (${token.login})`}
              </option>
            ))}
            <option value="paste">Pegar otro token…</option>
          </select>
        )}
        {showBox && (
          <input
            id={id}
            type="password"
            value={value.token}
            onChange={(e) => onChange({ tokenId: '', token: e.target.value })}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="next"
            placeholder="github_pat_…"
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            className={`${inputClass} font-mono`}
          />
        )}
      </div>
    </Field>
  );
}

const PREFIX = 'https://github.com/';
const labelOf = (url: string) =>
  url.startsWith(PREFIX) ? url.slice(PREFIX.length).replace(/\.git$/, '') : url;

/** The repo to add: chosen from the saved token's list, or its link. */
export function RepoField(props: {
  id: string;
  value: string;
  onChange: (url: string) => void;
  /** The saved token whose repos are offered; empty: only the link. */
  tokenId: string;
  error?: string | undefined;
  hint?: ReactNode;
}) {
  // Each token starts a new picker, with the repo already chosen.
  if (props.tokenId !== '') return <RepoPicker key={props.tokenId} {...props} />;
  const { id, error } = props;
  return (
    <Field id={id} label="Repo de GitHub" error={error} hint={props.hint}>
      <input
        id={id}
        type="url"
        inputMode="url"
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="next"
        placeholder="https://github.com/usuario/repo"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : props.hint ? `${id}-hint` : undefined}
        className={`${inputClass} font-mono`}
      />
    </Field>
  );
}

/** Rows on screen: past these, typing is faster than scrolling. */
const MAX_ROWS = 50;

export function matchRepos(repos: GithubRepoOption[], text: string): GithubRepoOption[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  return repos.filter((repo) => {
    const target = `${repo.fullName} ${repo.description ?? ''}`.toLowerCase();
    return words.every((word) => target.includes(word));
  });
}

function RepoPicker(props: {
  id: string;
  value: string;
  onChange: (url: string) => void;
  tokenId: string;
  error?: string | undefined;
}) {
  const { id, value, onChange } = props;
  const [state, reload] = useGithubRepos(props.tokenId);
  const [text, setText] = useState(() => labelOf(value));
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);

  const repos = state.status === 'ready' ? state.repos : [];
  // With a repo chosen, opening the list shows them all again.
  const found = matchRepos(repos, value !== '' && text === labelOf(value) ? '' : text);
  const rows = found.slice(0, MAX_ROWS);
  const index = Math.min(active, rows.length - 1);
  const expanded = open && rows.length > 0;

  const choose = (repo: GithubRepoOption) => {
    onChange(repo.url);
    setText(repo.fullName);
    setOpen(false);
  };
  const type = (next: string) => {
    setText(next);
    setOpen(true);
    setActive(0);
    // A link works too: a repo the list does not bring.
    onChange(/^https?:\/\//i.test(next.trim()) ? next : '');
  };
  const leave = () => {
    setOpen(false);
    const exact = repos.find((r) => r.fullName.toLowerCase() === text.trim().toLowerCase());
    if (value === '' && exact) choose(exact);
  };

  const error =
    props.error && value === '' ? 'Elige un repo de la lista o pega su link.' : props.error;
  return (
    <Field
      id={id}
      label="Repo de GitHub"
      error={error}
      hint={
        state.status === 'loading' ? (
          'Leyendo los repos del token…'
        ) : state.status === 'error' ? (
          <>
            <span className="text-amber-300">{state.message}</span> Puedes pegar el link del repo, o{' '}
            <Reload onClick={reload}>reintentar</Reload>.
          </>
        ) : repos.length === 0 ? (
          <>
            Este token no puede escribir en ningún repo. Revisa en GitHub a qué repos tiene acceso y{' '}
            <Reload onClick={reload}>actualiza la lista</Reload>.
          </>
        ) : (
          <>
            {state.truncated
              ? `Los ${repos.length} repos con cambios más recientes; para otro, pega su link.`
              : repos.length === 1
                ? '1 repo donde puedes escribir.'
                : `${repos.length} repos donde puedes escribir.`}{' '}
            <Reload onClick={reload}>Actualizar</Reload>
          </>
        )
      }
    >
      <input
        id={id}
        role="combobox"
        aria-expanded={expanded}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={expanded ? `${id}-option-${index}` : undefined}
        value={text}
        onChange={(e) => type(e.target.value)}
        onFocus={(e) => {
          setOpen(true);
          setActive(0);
          e.currentTarget.select();
        }}
        onClick={() => setOpen(true)}
        onBlur={leave}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            setOpen(true);
            const step = e.key === 'ArrowDown' ? 1 : -1;
            setActive(Math.max(0, Math.min(index + step, rows.length - 1)));
          } else if (e.key === 'Enter' && expanded) {
            e.preventDefault();
            const repo = rows[index];
            if (repo) choose(repo);
          } else if (e.key === 'Escape') {
            setOpen(false);
          }
        }}
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        placeholder="Busca por nombre"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : `${id}-hint`}
        className={`${inputClass} font-mono`}
      />
      {expanded && (
        <ul
          id={`${id}-list`}
          role="listbox"
          aria-label="Repos del token"
          className="mt-1.5 max-h-72 overflow-y-auto overscroll-contain rounded-xl bg-zinc-900 p-1 ring-1 ring-zinc-700"
        >
          {rows.map((repo, i) => (
            <li
              key={repo.fullName}
              id={`${id}-option-${i}`}
              ref={(el) => {
                if (i === index) el?.scrollIntoView?.({ block: 'nearest' });
              }}
              role="option"
              aria-selected={i === index}
              // The input keeps the focus: its blur would close the list before the click.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(repo)}
              className="cursor-pointer rounded-lg px-3 py-2.5 hover:bg-zinc-800 aria-selected:bg-zinc-800 lg:py-1.5"
            >
              <span className="flex items-baseline gap-2">
                <span className="truncate font-mono text-sm text-zinc-200">{repo.fullName}</span>
                {repo.private && <span className="shrink-0 text-xs text-zinc-500">Privado</span>}
              </span>
              {repo.description && (
                <span className="block truncate text-xs text-zinc-500">{repo.description}</span>
              )}
            </li>
          ))}
          {found.length > rows.length && (
            <li role="presentation" className="px-3 py-2 text-xs text-zinc-500">
              Hay {found.length - rows.length} más: sigue escribiendo para encontrarlos.
            </li>
          )}
        </ul>
      )}
      {open &&
        state.status === 'ready' &&
        repos.length > 0 &&
        rows.length === 0 &&
        value === '' && (
          <p role="status" className="mt-1.5 text-sm text-zinc-400">
            Ningún repo coincide. Si no está en la lista, pega su link.
          </p>
        )}
    </Field>
  );
}

function Reload({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="text-emerald-400 underline underline-offset-2"
    >
      {children}
    </button>
  );
}
