import { useState } from 'react';
import { syncResultSchema, type ProjectDto, type RepoSyncResult } from '@devpod/shared';
import { api, ApiError } from '../api.js';
import { notifyDiff, openSession } from '../projectEvents.js';
import { Icon } from './Icon.js';
import { repoName } from './PublishButton.js';

const commits = (n: number) => (n === 1 ? '1 commit' : `${n} commits`);

/** One line per repo of what "Traer de GitHub" did. */
export function syncText(repo: RepoSyncResult): string {
  switch (repo.status) {
    case 'up_to_date':
      return 'Ya tienes todo lo de GitHub.';
    case 'fast_forwarded':
      return `Se trajeron ${commits(repo.behind)} de GitHub.`;
    case 'no_remote_branch':
      return `La rama ${repo.branch} todavía no existe en GitHub: se crea al publicar.`;
    case 'needs_merge':
      return `GitHub tiene ${commits(repo.behind)} que no están aquí y aquí hay trabajo sin publicar: Claude los está integrando en el chat.`;
    case 'failed':
      return repo.error ?? 'No se pudo leer GitHub.';
  }
}

/**
 * Brings the preview branch from GitHub (F8-01). When it needs a merge, the server starts a
 * conversation where Claude does it: that chat is opened.
 */
export function SyncButton({
  project,
  onOpenChat,
  onResult,
}: {
  project: ProjectDto;
  /** Phone: go to the chat tab where Claude merges. */
  onOpenChat?: (() => void) | undefined;
  /** The text to show under the header (null clears it). */
  onResult: (text: { tone: 'ok' | 'error'; lines: string[] } | null) => void;
}) {
  const [busy, setBusy] = useState(false);

  async function sync() {
    setBusy(true);
    onResult(null);
    try {
      const result = await api(
        `/api/projects/${encodeURIComponent(project.id)}/sync`,
        syncResultSchema,
        { method: 'POST' },
      );
      notifyDiff(project.id, result.diff);
      const several = result.repos.length > 1;
      onResult({
        tone: result.repos.some((r) => r.status === 'failed') ? 'error' : 'ok',
        lines: result.repos.map((r) => (several ? `${repoName(r.path)}: ` : '') + syncText(r)),
      });
      if (result.sessionId !== null) {
        openSession(project.id, result.sessionId);
        onOpenChat?.();
      }
    } catch (error) {
      onResult({
        tone: 'error',
        lines: [error instanceof ApiError ? error.message : 'No se pudo traer los cambios.'],
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      onClick={() => void sync()}
      disabled={busy}
      aria-label="Traer cambios de GitHub"
      title="Traer cambios de GitHub"
      className="flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-sm text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100 disabled:opacity-50"
    >
      <Icon name="download" className="size-4" />
      {busy ? 'Trayendo…' : 'Traer'}
    </button>
  );
}
