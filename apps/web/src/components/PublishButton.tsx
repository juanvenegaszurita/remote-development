import { useEffect, useState } from 'react';
import {
  commitSuggestionSchema,
  publishResultSchema,
  type DiffSummary,
  type ProjectDto,
} from '@devpod/shared';
import { api, ApiError } from '../api.js';
import { useDiff } from '../hooks/useDiff.js';
import { notifyDeploy, notifyDiff } from '../projectEvents.js';
import { Icon } from './Icon.js';

/** Commit and push to the preview branch, after reviewing the changes. */
export function PublishButton({
  project,
  className = '',
}: {
  project: ProjectDto;
  className?: string;
}) {
  if (project.status !== 'ready') return <Button className={className} disabled />;
  return <ReadyPublishButton project={project} className={className} />;
}

function Button(props: {
  className: string;
  disabled: boolean;
  onClick?: (() => void) | undefined;
  title?: string | undefined;
}) {
  return (
    <button
      type="button"
      disabled={props.disabled}
      onClick={props.onClick}
      title={props.title}
      className={`inline-flex items-center justify-center gap-2 rounded-xl bg-zinc-100 px-4 py-2 font-medium text-zinc-900 disabled:opacity-40 ${props.className}`}
    >
      <Icon name="upload" className="size-4" />
      Publicar
    </button>
  );
}

function ReadyPublishButton({ project, className }: { project: ProjectDto; className: string }) {
  const { state } = useDiff(project.id);
  const [reviewing, setReviewing] = useState<DiffSummary | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const diff = state.status === 'ready' ? state.diff : null;
  const empty = !diff || diff.files.length === 0;

  useEffect(() => {
    if (done === null) return;
    const timer = setTimeout(() => setDone(null), 6000);
    return () => clearTimeout(timer);
  }, [done]);

  return (
    <>
      <Button
        className={className}
        disabled={empty}
        title={empty ? 'No hay cambios para publicar' : undefined}
        onClick={() => {
          if (diff) setReviewing(diff);
        }}
      />
      {done && (
        <p role="status" className="sr-only">
          {done}
        </p>
      )}
      {done && <Toast text={done} />}
      {reviewing && (
        <PublishDialog
          project={project}
          diff={reviewing}
          onClose={() => setReviewing(null)}
          onPublished={(text) => {
            setReviewing(null);
            setDone(text);
          }}
        />
      )}
    </>
  );
}

function Toast({ text }: { text: string }) {
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-24 z-50 flex justify-center px-4 lg:top-16 lg:bottom-auto">
      <p className="rounded-xl bg-emerald-500/15 px-4 py-2 text-sm text-emerald-200 ring-1 ring-emerald-500/30 backdrop-blur">
        {text}
      </p>
    </div>
  );
}

function PublishDialog(props: {
  project: ProjectDto;
  diff: DiffSummary;
  onClose: () => void;
  onPublished: (text: string) => void;
}) {
  const { project, diff, onClose } = props;
  const [message, setMessage] = useState('');
  const [suggesting, setSuggesting] = useState(true);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const base = `/api/projects/${encodeURIComponent(project.id)}`;

  // Claude suggests a message; what the user already typed is never replaced.
  useEffect(() => {
    let live = true;
    api(`${base}/publish/suggestion`, commitSuggestionSchema, { method: 'POST' }).then(
      ({ message: suggestion }) => {
        if (!live) return;
        setSuggesting(false);
        setMessage((current) => (current === '' ? suggestion : current));
      },
      () => {
        if (live) setSuggesting(false);
      },
    );
    return () => {
      live = false;
    };
  }, [base]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  async function publish() {
    setBusy(true);
    setError(null);
    try {
      const result = await api(`${base}/publish`, publishResultSchema, {
        method: 'POST',
        body: { version: diff.version, message },
      });
      notifyDiff(project.id, result.diff);
      notifyDeploy(project.id, null);
      props.onPublished(`Publicado en ${result.branch} (${result.commit.slice(0, 7)}).`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo publicar.');
      setBusy(false);
    }
  }

  const blank = message.trim() === '';
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-4 sm:items-center"
      onClick={() => !busy && onClose()}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="publish-title"
        className="pb-safe flex max-h-full w-full max-w-lg flex-col rounded-2xl bg-zinc-900 p-5 ring-1 ring-zinc-700"
        onClick={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          if (!blank && !busy) void publish();
        }}
      >
        <h2 id="publish-title" className="font-semibold text-zinc-100">
          Publicar en <span className="font-mono">{project.previewBranch}</span>
        </h2>
        <p className="mt-1 text-sm text-zinc-400">
          {diff.files.length} {diff.files.length === 1 ? 'archivo' : 'archivos'} ·{' '}
          <span className="text-emerald-400">+{diff.additions}</span>{' '}
          <span className="text-red-400">−{diff.deletions}</span>. Se hace un commit con estos
          cambios y se sube a GitHub; Coolify despliega la rama.
        </p>
        <label htmlFor="commit-message" className="mt-4 text-sm font-medium text-zinc-300">
          Mensaje del commit
        </label>
        <textarea
          id="commit-message"
          value={message}
          onChange={(event) => {
            setTouched(true);
            setMessage(event.target.value);
          }}
          rows={4}
          maxLength={5000}
          placeholder={suggesting ? 'Claude está sugiriendo un mensaje…' : 'Describe los cambios'}
          aria-invalid={touched && blank}
          className="mt-1.5 min-h-24 w-full resize-y rounded-xl bg-zinc-950 px-3 py-2 font-mono text-sm text-zinc-100 ring-1 ring-zinc-700 placeholder:text-zinc-500 focus:ring-zinc-500 focus:outline-none"
        />
        {suggesting && (
          <p className="mt-1 text-xs text-zinc-500" aria-live="polite">
            Pidiendo una sugerencia a Claude…
          </p>
        )}
        {error && (
          <p role="alert" className="mt-3 text-sm text-red-300">
            {error}
          </p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="rounded-xl px-4 py-2.5 text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
          >
            Cancelar
          </button>
          <button
            type="submit"
            disabled={busy || blank}
            className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 font-medium text-emerald-950 disabled:opacity-40"
          >
            <Icon name="upload" className="size-4" />
            {busy ? 'Publicando…' : 'Publicar'}
          </button>
        </div>
      </form>
    </div>
  );
}
