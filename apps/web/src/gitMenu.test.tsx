// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { GitResult, GitStatus, ProjectDto, ProviderStatus } from '@devpod/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChangesPanel } from './components/ChangesPanel.js';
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

const status = (extra: Partial<GitStatus> = {}): GitStatus => ({
  repo: 'main',
  path: '',
  branch: 'main',
  head: 'abc12345',
  previewBranch: 'preview',
  dirty: false,
  state: 'clean',
  stashes: 0,
  canUndoCommit: false,
  branches: [
    {
      name: 'main',
      current: true,
      local: true,
      remote: true,
      commit: 'abc12345',
      ahead: 1,
      behind: 0,
    },
    {
      name: 'preview',
      current: false,
      local: false,
      remote: true,
      commit: 'def67890',
      ahead: null,
      behind: null,
    },
    {
      name: 'feature-x',
      current: false,
      local: true,
      remote: false,
      commit: '11112222',
      ahead: null,
      behind: null,
    },
  ],
  ...extra,
});

const result = (extra: Partial<GitResult> = {}): GitResult => ({
  lines: ['Hecho.'],
  failed: false,
  sessionId: null,
  diff: empty,
  ...extra,
});

interface Served {
  fetch: ReturnType<typeof vi.fn>;
  posts: () => unknown[];
}

/** The API of the git menu: `git` is its status; `post` answers the operations. */
function serve(
  options: {
    git?: GitStatus | { status: number; body: unknown };
    post?: { status: number; body: unknown };
  } = {},
): Served {
  const git = options.git ?? status();
  const post = options.post ?? { status: 200, body: result() };
  const fetch = vi.fn((url: string, init?: RequestInit) => {
    if (url.includes('/git') && init?.method === 'POST') {
      return Promise.resolve(new Response(JSON.stringify(post.body), { status: post.status }));
    }
    if (url.includes('/git?')) {
      const body = 'status' in git && 'body' in git ? git : { status: 200, body: git };
      return Promise.resolve(new Response(JSON.stringify(body.body), { status: body.status }));
    }
    return Promise.resolve(new Response(JSON.stringify(empty)));
  });
  vi.stubGlobal('fetch', fetch);
  return {
    fetch,
    posts: () =>
      fetch.mock.calls
        .filter(([url, init]) => String(url).includes('/git') && init?.method === 'POST')
        .map(([, init]) => JSON.parse(String((init as RequestInit).body)) as unknown),
  };
}

async function openMenu() {
  // The button names the branch once the status is read.
  const button = await screen.findByRole('button', { name: 'Menú de git' });
  await screen.findByText('main');
  fireEvent.click(button);
  return screen.getByRole('menu', { name: 'Comandos de git' });
}

const item = (menu: HTMLElement, name: RegExp | string) =>
  within(menu).getByRole('menuitem', { name });

describe('the git menu', () => {
  it('shows the branch on its button and groups the commands', async () => {
    serve();
    render(<ChangesPanel project={project} layout="unified" />);
    const menu = await openMenu();
    for (const group of ['Rama', 'Sincronizar con GitHub', 'Historia']) {
      expect(within(menu).getByText(group)).toBeTruthy();
    }
    for (const name of [
      /Cambiar de rama/,
      /Nueva rama/,
      /Borrar una rama/,
      /Actualizar ramas/,
      /Traer de GitHub/,
      /Subir a GitHub/,
      /Rebase sobre otra rama/,
      /Guardar cambios aparte/,
      /Recuperar lo guardado aparte/,
      /Deshacer el último commit/,
    ]) {
      expect(item(menu, name)).toBeTruthy();
    }
  });

  it('turns off what makes no sense now', async () => {
    serve();
    render(<ChangesPanel project={project} layout="unified" />);
    const menu = await openMenu();
    // Nothing pending, nothing saved aside, nothing to undo.
    for (const name of [/Guardar cambios aparte/, /Recuperar lo guardado/, /Deshacer el último/]) {
      expect((item(menu, name) as HTMLButtonElement).disabled).toBe(true);
    }
    expect((item(menu, /Cambiar de rama/) as HTMLButtonElement).disabled).toBe(false);
  });

  it('turns on stash, recover and undo when there is something to do', async () => {
    serve({ git: status({ dirty: true, stashes: 2, canUndoCommit: true }) });
    render(<ChangesPanel project={project} layout="unified" />);
    const menu = await openMenu();
    expect((item(menu, /Guardar cambios aparte/) as HTMLButtonElement).disabled).toBe(false);
    expect((item(menu, /Recuperar lo guardado aparte \(2\)/) as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect((item(menu, /Deshacer el último/) as HTMLButtonElement).disabled).toBe(false);
  });

  it('closes with Escape', async () => {
    serve();
    render(<ChangesPanel project={project} layout="unified" />);
    await openMenu();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('says why when the folder cannot be read now', async () => {
    serve({
      git: { status: 409, body: { error: 'project_busy', message: 'Claude está trabajando.' } },
    });
    render(<ChangesPanel project={project} layout="unified" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Menú de git' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Claude está trabajando.');
    expect(
      (
        within(screen.getByRole('menu')).getByRole('menuitem', {
          name: /Cambiar de rama/,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });
});

describe('quick commands', () => {
  it('reads the branches of GitHub with one tap and says what happened', async () => {
    const api = serve({
      post: { status: 200, body: result({ lines: ['Se leyeron 3 ramas de GitHub.'] }) },
    });
    render(<ChangesPanel project={project} layout="unified" />);
    fireEvent.click(item(await openMenu(), /Actualizar ramas/));
    expect((await screen.findByRole('status')).textContent).toBe('Se leyeron 3 ramas de GitHub.');
    expect(api.posts()).toEqual([{ op: 'fetch', repo: 'main' }]);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('shows the error of a command that failed', async () => {
    serve({
      git: status({ dirty: true }),
      post: { status: 409, body: { error: 'x', message: 'No se pudo.' } },
    });
    render(<ChangesPanel project={project} layout="unified" />);
    fireEvent.click(item(await openMenu(), /Guardar cambios aparte/));
    expect((await screen.findByRole('alert')).textContent).toBe('No se pudo.');
  });
});

describe('branches', () => {
  it('switches to another branch', async () => {
    const api = serve();
    render(<ChangesPanel project={project} layout="unified" />);
    fireEvent.click(item(await openMenu(), /Cambiar de rama/));
    const dialog = await screen.findByRole('alertdialog', { name: 'Cambiar de rama' });
    expect(within(dialog).queryByRole('radio', { name: /^main/ })).toBeNull();
    fireEvent.click(within(dialog).getByRole('radio', { name: /feature-x/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cambiar' }));
    await screen.findByRole('status');
    expect(api.posts()).toEqual([{ op: 'checkout', repo: 'main', branch: 'feature-x' }]);
  });

  it('does not offer to switch with pending changes', async () => {
    serve({ git: status({ dirty: true }) });
    render(<ChangesPanel project={project} layout="unified" />);
    fireEvent.click(item(await openMenu(), /Cambiar de rama/));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/Hay cambios sin commit/)).toBeTruthy();
    expect(
      (within(dialog).getByRole('button', { name: 'Cambiar' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('creates a branch from another one', async () => {
    const api = serve();
    render(<ChangesPanel project={project} layout="unified" />);
    fireEvent.click(item(await openMenu(), /Nueva rama/));
    const dialog = await screen.findByRole('alertdialog', { name: 'Nueva rama' });
    const create = within(dialog).getByRole('button', {
      name: 'Crear y cambiar',
    }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    fireEvent.change(within(dialog).getByPlaceholderText('feature/mi-cambio'), {
      target: { value: 'feature/nueva' },
    });
    fireEvent.change(within(dialog).getByLabelText('Desde'), {
      target: { value: 'origin/preview' },
    });
    expect(create.disabled).toBe(false);
    fireEvent.click(create);
    await screen.findByRole('status');
    expect(api.posts()).toEqual([
      {
        op: 'checkout',
        repo: 'main',
        branch: 'feature/nueva',
        create: true,
        from: 'origin/preview',
      },
    ]);
  });

  it('refuses a name that git would not take', async () => {
    serve();
    render(<ChangesPanel project={project} layout="unified" />);
    fireEvent.click(item(await openMenu(), /Nueva rama/));
    const dialog = await screen.findByRole('alertdialog');
    const create = within(dialog).getByRole('button', {
      name: 'Crear y cambiar',
    }) as HTMLButtonElement;
    for (const name of ['con espacio', '-flag', 'a..b']) {
      fireEvent.change(within(dialog).getByPlaceholderText('feature/mi-cambio'), {
        target: { value: name },
      });
      expect(create.disabled, name).toBe(true);
    }
  });

  it('deletes a branch, forcing it only when asked', async () => {
    const api = serve();
    render(<ChangesPanel project={project} layout="unified" />);
    fireEvent.click(item(await openMenu(), /Borrar una rama/));
    const dialog = await screen.findByRole('alertdialog', { name: 'Borrar una rama' });
    fireEvent.click(within(dialog).getByRole('checkbox'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Borrar' }));
    await screen.findByRole('status');
    expect(api.posts()).toEqual([
      { op: 'deleteBranch', repo: 'main', branch: 'feature-x', force: true },
    ]);
  });
});

describe('pull', () => {
  it('brings the preview branch with a merge by default', async () => {
    const api = serve();
    render(<ChangesPanel project={project} layout="unified" />);
    fireEvent.click(item(await openMenu(), /Traer de GitHub/));
    const dialog = await screen.findByRole('alertdialog', { name: 'Traer de GitHub' });
    expect((within(dialog).getByLabelText('Rama de GitHub') as HTMLSelectElement).value).toBe(
      'preview',
    );
    // Only Claude in this pod: nobody to choose.
    expect(within(dialog).queryByLabelText('Si hay conflictos, los resuelve')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Traer' }));
    await screen.findByRole('status');
    expect(api.posts()).toEqual([{ op: 'pull', mode: 'merge', repo: 'main', branch: 'preview' }]);
  });

  it('can rebase another branch, and lets Cursor solve the conflicts', async () => {
    const providers: ProviderStatus[] = [
      { id: 'claude', label: 'Claude', installed: true, configured: true },
      { id: 'cursor', label: 'Cursor', installed: true, configured: true },
    ];
    const api = serve({
      post: { status: 200, body: result({ sessionId: 's-rebase', lines: ['Conflictos.'] }) },
    });
    const openChat = vi.fn();
    render(
      <ChangesPanel
        project={project}
        layout="unified"
        providers={providers}
        onOpenChat={openChat}
      />,
    );
    fireEvent.click(item(await openMenu(), /Traer de GitHub/));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.change(within(dialog).getByLabelText('Rama de GitHub'), {
      target: { value: 'main' },
    });
    fireEvent.click(within(dialog).getByRole('radio', { name: /Rebase/ }));
    fireEvent.change(within(dialog).getByLabelText('Si hay conflictos, los resuelve'), {
      target: { value: 'cursor' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Traer' }));
    await screen.findByRole('status');
    expect(api.posts()).toEqual([
      { op: 'pull', mode: 'rebase', repo: 'main', branch: 'main', provider: 'cursor' },
    ]);
    // The conversation where it is solved is opened.
    expect(openChat).toHaveBeenCalledTimes(1);
    expect(preferredSession('p1')).toBe('s-rebase');
  });

  it('with several repos it can pull in all of them', async () => {
    const several: ProjectDto = {
      ...project,
      repos: [
        {
          id: 'main',
          principal: true,
          path: 'web',
          repoUrl: '',
          role: 'frontend',
          previewBranch: 'preview',
          coolifyAppUuid: null,
          status: 'ready',
          statusDetail: null,
        },
        {
          id: 'r2',
          principal: false,
          path: 'api',
          repoUrl: '',
          role: 'backend',
          previewBranch: 'preview',
          coolifyAppUuid: null,
          status: 'ready',
          statusDetail: null,
        },
      ],
    };
    const api = serve();
    render(<ChangesPanel project={several} layout="unified" />);
    fireEvent.click(item(await openMenu(), /Traer de GitHub/));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.change(within(dialog).getByLabelText('Dónde'), { target: { value: 'all' } });
    expect(within(dialog).queryByLabelText('Rama de GitHub')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Traer' }));
    await screen.findByRole('status');
    expect(api.posts()).toEqual([{ op: 'pull', mode: 'merge' }]);
  });
});

describe('push', () => {
  it('pushes the current branch by name', async () => {
    const api = serve();
    render(<ChangesPanel project={project} layout="unified" />);
    fireEvent.click(item(await openMenu(), /Subir a GitHub/));
    const dialog = await screen.findByRole('alertdialog', { name: 'Subir a GitHub' });
    expect((within(dialog).getByLabelText('Rama de GitHub') as HTMLInputElement).value).toBe(
      'main',
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Subir' }));
    await screen.findByRole('status');
    expect(api.posts()).toEqual([{ op: 'push', repo: 'main', branch: 'main' }]);
  });

  it('warns about the preview branch and about forcing', async () => {
    const api = serve();
    render(<ChangesPanel project={project} layout="unified" />);
    fireEvent.click(item(await openMenu(), /Subir a GitHub/));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.change(within(dialog).getByLabelText('Rama de GitHub'), {
      target: { value: 'preview' },
    });
    expect(within(dialog).getByText(/Coolify la despliega/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('checkbox'));
    expect(within(dialog).getByText(/se pierden en esa rama/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Subir forzado' }));
    await screen.findByRole('status');
    expect(api.posts()).toEqual([{ op: 'push', repo: 'main', branch: 'preview', force: true }]);
  });

  it('keeps the dialog open and shows why the server refused', async () => {
    serve({
      post: {
        status: 409,
        body: {
          error: 'push_diverged',
          message: 'La rama en GitHub tiene commits que no están aquí.',
        },
      },
    });
    render(<ChangesPanel project={project} layout="unified" />);
    fireEvent.click(item(await openMenu(), /Subir a GitHub/));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Subir' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain(
      'commits que no están',
    );
    expect(screen.getByRole('alertdialog')).toBeTruthy();
  });
});

describe('rebase and history', () => {
  it('rebases over the preview branch of GitHub by default', async () => {
    const api = serve();
    render(<ChangesPanel project={project} layout="unified" />);
    fireEvent.click(item(await openMenu(), /Rebase sobre otra rama/));
    const dialog = await screen.findByRole('alertdialog', { name: 'Rebase sobre otra rama' });
    expect((within(dialog).getByLabelText('Encima de') as HTMLSelectElement).value).toBe(
      'origin/preview',
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rebasar' }));
    await screen.findByRole('status');
    expect(api.posts()).toEqual([{ op: 'rebase', repo: 'main', onto: 'origin/preview' }]);
  });

  it('undoes the last commit after confirming', async () => {
    const api = serve({ git: status({ canUndoCommit: true }) });
    render(<ChangesPanel project={project} layout="unified" />);
    fireEvent.click(item(await openMenu(), /Deshacer el último commit/));
    const dialog = await screen.findByRole('alertdialog');
    expect(api.posts()).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Deshacer commit' }));
    await screen.findByRole('status');
    expect(api.posts()).toEqual([{ op: 'undoCommit', repo: 'main' }]);
  });

  it('warns when a rebase was left half way', async () => {
    serve({ git: status({ state: 'rebasing' }) });
    render(<ChangesPanel project={project} layout="unified" />);
    const menu = await openMenu();
    expect(within(menu).getByText(/rebase a medias/)).toBeTruthy();
  });
});
