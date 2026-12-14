// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { DiffSummary, ProjectDto, PublishRecord } from '@devpod/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChangesPanel } from './components/ChangesPanel.js';
import { PublishButton } from './components/PublishButton.js';
import { PreviewPanel } from './components/PreviewPanel.js';
import { PublishHistory } from './components/PublishHistory.js';
import { notifyDeploy } from './projectEvents.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const repo = (id: string, path: string, branch: string) => ({
  id,
  principal: id === 'main',
  path,
  repoUrl: `https://github.com/acme/${path || 'api'}`,
  role: 'other' as const,
  previewBranch: branch,
  coolifyAppUuid: null,
  status: 'ready' as const,
  statusDetail: null,
});

const project: ProjectDto = {
  id: 'w1',
  slug: 'tienda',
  name: 'Tienda',
  repoUrl: 'https://github.com/acme/api',
  previewBranch: 'preview',
  coolifyAppUuid: null,
  workflowMode: 'chat',
  status: 'ready',
  statusDetail: null,
  createdAt: '',
  repos: [repo('main', '', 'preview'), repo('r2', 'web', 'staging')],
};

const file = (path: string, repoId?: string) => ({
  path,
  oldPath: null,
  status: 'modified' as const,
  additions: 1,
  deletions: 0,
  binary: false,
  untracked: false,
  ...(repoId ? { repo: repoId } : {}),
});

const diff: DiffSummary = {
  base: 'a'.repeat(40),
  version: 'all-1',
  additions: 2,
  deletions: 0,
  files: [file('src/server.ts'), file('web/src/app.ts', 'r2')],
  repos: [
    {
      repo: 'main',
      path: '',
      base: 'a'.repeat(40),
      version: 'm-1',
      files: 1,
      additions: 1,
      deletions: 0,
    },
    {
      repo: 'r2',
      path: 'web',
      base: 'b'.repeat(40),
      version: 'w-1',
      files: 1,
      additions: 1,
      deletions: 0,
    },
  ],
};

type Handler = (url: string, body: unknown) => { status?: number; body: unknown };

function stub(handler: Handler) {
  const posts: { url: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const body: unknown = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (init?.method === 'POST') posts.push({ url, body });
      const answer = handler(url, body);
      return Promise.resolve(
        new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 }),
      );
    }),
  );
  return posts;
}

describe('changes of a workspace', () => {
  it('groups the files by repo and discards only the chosen repo', async () => {
    const posts = stub((url) =>
      url.endsWith('/discard')
        ? {
            body: {
              ...diff,
              version: 'all-2',
              files: [diff.files[0]],
              repos: [diff.repos?.[0], { ...diff.repos?.[1], version: 'w-2', files: 0 }],
            },
          }
        : url.includes('/diff/file')
          ? { body: { path: 'x', patch: '', binary: false, truncated: false } }
          : { body: diff },
    );
    render(<ChangesPanel project={project} layout="unified" />);
    const web = await screen.findByRole('region', { name: 'Repo web/' });
    expect(within(web).getByText('web/src/app.ts')).toBeTruthy();
    const principal = screen.getByRole('region', { name: 'Repo principal' });
    expect(within(principal).getByText('src/server.ts')).toBeTruthy();
    expect(within(principal).queryByText('web/src/app.ts')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Descartar los cambios de web/' }));
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByText('¿Descartar los cambios de web/?')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Descartar' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.body).toEqual({ version: 'w-1', repo: 'r2' });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Repo web/' })).toBeNull());
  });
});

describe('publishing a workspace', () => {
  it('lists the repos, and keeps the dialog to retry the one that failed', async () => {
    let publishCalls = 0;
    const posts = stub((url) => {
      if (url.endsWith('/suggestion')) return { body: { message: 'feat: precio' } };
      if (url.endsWith('/publish')) {
        publishCalls += 1;
        if (publishCalls === 1) {
          return {
            body: {
              commit: 'c'.repeat(40),
              branch: 'preview',
              diff: {
                ...diff,
                version: 'all-3',
                files: [diff.files[1]],
                repos: [
                  { ...diff.repos?.[0], files: 0 },
                  { ...diff.repos?.[1], version: 'w-3' },
                ],
              },
              repos: [
                {
                  repo: 'main',
                  path: '',
                  branch: 'preview',
                  status: 'pushed',
                  commit: 'c'.repeat(40),
                  error: null,
                },
                {
                  repo: 'r2',
                  path: 'web',
                  branch: 'staging',
                  status: 'failed',
                  commit: null,
                  error: 'GitHub rechazó el push',
                },
              ],
            },
          };
        }
        return {
          body: {
            commit: 'd'.repeat(40),
            branch: 'staging',
            diff: { ...diff, version: 'all-4', files: [], repos: [] },
            repos: [
              {
                repo: 'r2',
                path: 'web',
                branch: 'staging',
                status: 'pushed',
                commit: 'd'.repeat(40),
                error: null,
              },
            ],
          },
        };
      }
      return { body: diff };
    });
    render(<PublishButton project={project} />);
    const open = await screen.findByRole('button', { name: 'Publicar' });
    await waitFor(() => expect((open as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(open);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Publicar en 2 repos')).toBeTruthy();
    expect(within(dialog).getByText('web/ → staging')).toBeTruthy();
    await waitFor(() =>
      expect((screen.getByLabelText('Mensaje del commit') as HTMLTextAreaElement).value).toBe(
        'feat: precio',
      ),
    );
    const submit = within(dialog).getAllByRole('button', { name: 'Publicar' }).at(-1);
    if (submit) fireEvent.click(submit);

    expect(await screen.findByText('Algunos repos no se publicaron')).toBeTruthy();
    expect(screen.getByText('GitHub rechazó el push')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Publicado en todos los repos')).toBeTruthy();
    const publishPosts = posts.filter((p) => p.url.endsWith('/publish'));
    expect(publishPosts.map((p) => p.body)).toEqual([
      { version: 'all-1', message: 'feat: precio' },
      { version: 'w-3', message: 'feat: precio', repo: 'r2' },
    ]);
  });

  it('the history says which repo each publish pushed', async () => {
    const record = (id: string, repoPath: string): PublishRecord => ({
      id,
      branch: 'preview',
      commit: 'e'.repeat(40),
      message: 'feat: precio',
      status: 'pushed',
      error: null,
      deployStatus: null,
      createdAt: new Date().toISOString(),
      repo: repoPath === '' ? 'main' : 'r2',
      repoPath,
    });
    stub(() => ({ body: [record('1', ''), record('2', 'web')] }));
    render(<PublishHistory projectId="w1" />);
    expect(await screen.findByText('web/')).toBeTruthy();
    expect(screen.getByText('principal')).toBeTruthy();
  });
});

describe('preview of a workspace', () => {
  it('shows each repo app with its link, and follows each one apart', async () => {
    const urls: string[] = [];
    stub((url) => {
      urls.push(url);
      if (url.includes('/publishes')) return { body: [] };
      const web = url.includes('repo=r2');
      return {
        body: {
          state: 'running',
          url: web ? 'https://web.example.com/' : 'https://api.example.com/',
          commit: null,
          updatedAt: null,
          message: null,
          ...(web ? { repo: 'r2' } : {}),
        },
      };
    });
    render(<PreviewPanel project={project} />);
    const web = await screen.findByRole('region', { name: 'Preview de web/' });
    expect(await within(web).findByText('https://web.example.com/')).toBeTruthy();
    const api = screen.getByRole('region', { name: 'Preview de principal' });
    expect(await within(api).findByText('https://api.example.com/')).toBeTruthy();
    expect(within(web).getByText('staging')).toBeTruthy();
    expect(urls).toContain('/api/projects/w1/deploy?repo=r2');
    expect(urls).toContain('/api/projects/w1/deploy');

    // A deploy_status of web's app changes only web's card.
    act(() =>
      notifyDeploy('w1', {
        state: 'building',
        url: 'https://web.example.com/',
        commit: null,
        updatedAt: null,
        message: null,
        repo: 'r2',
      }),
    );
    expect(within(web).getByText('Construyendo')).toBeTruthy();
    expect(within(api).getByText('En línea')).toBeTruthy();
  });
});
