// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ProjectDto, SyncResult } from '@devpod/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChangesPanel } from './components/ChangesPanel.js';
import { syncText } from './components/SyncButton.js';
import { preferredSession } from './projectEvents.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const project: ProjectDto = {
  id: 'p1',
  slug: 'tienda',
  name: 'Tienda',
  repoUrl: 'https://github.com/acme/tienda',
  previewBranch: 'preview',
  coolifyAppUuid: null,
  workflowMode: 'chat',
  status: 'ready',
  statusDetail: null,
  createdAt: '',
  repos: [],
};
const empty = { base: 'a'.repeat(40), version: 'v1', additions: 0, deletions: 0, files: [] };

function serve(sync: { status: number; body: unknown }) {
  const fetch = vi.fn((url: string, init?: RequestInit) => {
    if (url.endsWith('/sync') && init?.method === 'POST') {
      return Promise.resolve(new Response(JSON.stringify(sync.body), { status: sync.status }));
    }
    return Promise.resolve(new Response(JSON.stringify(empty)));
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

const result = (repo: Partial<SyncResult['repos'][number]>, sessionId: string | null = null) => ({
  repos: [
    {
      repo: 'main',
      path: '',
      branch: 'preview',
      status: 'up_to_date',
      upstream: 'b'.repeat(40),
      behind: 0,
      error: null,
      ...repo,
    },
  ],
  sessionId,
  diff: empty,
});

describe('Traer de GitHub', () => {
  it('says when everything is already here', async () => {
    const fetch = serve({ status: 200, body: result({}) });
    render(<ChangesPanel project={project} layout="unified" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Traer cambios de GitHub' }));
    expect((await screen.findByRole('status')).textContent).toBe('Ya tienes todo lo de GitHub.');
    expect(fetch).toHaveBeenCalledWith(
      '/api/projects/p1/sync',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('opens the chat where Claude merges when both sides have commits', async () => {
    serve({ status: 200, body: result({ status: 'needs_merge', behind: 2 }, 's-merge') });
    const openChat = vi.fn();
    render(<ChangesPanel project={project} layout="unified" onOpenChat={openChat} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Traer cambios de GitHub' }));
    expect((await screen.findByRole('status')).textContent).toContain(
      'Claude los está integrando en el chat',
    );
    expect(openChat).toHaveBeenCalledTimes(1);
    expect(preferredSession('p1')).toBe('s-merge');
  });

  it('shows why GitHub could not be read', async () => {
    serve({
      status: 502,
      body: { error: 'fetch_failed', message: 'No se pudo leer la rama en GitHub.' },
    });
    render(<ChangesPanel project={project} layout="unified" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Traer cambios de GitHub' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'No se pudo leer la rama en GitHub.',
    );
  });
});

describe('syncText', () => {
  it('describes each outcome in Spanish', () => {
    const [base] = result({}).repos;
    if (!base) throw new Error('no repo');
    expect(syncText({ ...base, status: 'fast_forwarded', behind: 1 })).toBe(
      'Se trajeron 1 commit de GitHub.',
    );
    expect(syncText({ ...base, status: 'no_remote_branch' })).toContain('se crea al publicar');
    expect(syncText({ ...base, status: 'failed', error: 'sin acceso' })).toBe('sin acceso');
  });
});
