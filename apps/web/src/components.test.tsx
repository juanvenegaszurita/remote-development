// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { MessageDto, ProjectDto } from '@devpod/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatStream } from './chat/ChatStream.js';
import { Composer } from './chat/Composer.js';
import { ToolCard } from './chat/ToolCard.js';
import { ChatPanel } from './components/ChatPanel.js';
import { ApiError } from './api.js';
import { ArchiveButton } from './components/ArchiveButton.js';
import { DeleteProjectButton } from './components/DeleteProjectButton.js';
import { ChangesPanel } from './components/ChangesPanel.js';
import { PublishButton } from './components/PublishButton.js';
import { DeployChip } from './components/DeployStatus.js';
import { PreviewPanel } from './components/PreviewPanel.js';
import { notifyDeploy, notifyDiff } from './projectEvents.js';

afterEach(cleanup);

const message = (id: number, role: MessageDto['role'], content: MessageDto['content']) =>
  ({ id, sessionId: 's', turnId: 't', role, content, createdAt: '' }) satisfies MessageDto;

describe('ChatStream', () => {
  it('shows the user text as typed and the answer as Markdown', async () => {
    render(
      <ChatStream
        messages={[
          message(1, 'user', { kind: 'text', text: '**no es markdown**' }),
          message(2, 'assistant', { kind: 'text', text: 'Hola **mundo**' }),
        ]}
        liveText={null}
        running={false}
        queuedCount={0}
      />,
    );
    expect(screen.getByText('**no es markdown**')).toBeTruthy();
    // The Markdown chunk loads lazily; then the bold text is a <strong>.
    const strong = await screen.findByText('mundo', { selector: 'strong' }, { timeout: 5000 });
    expect(strong.tagName).toBe('STRONG');
  });

  it('never renders raw HTML from Claude', async () => {
    const { container } = render(
      <ChatStream
        messages={[
          message(1, 'assistant', {
            kind: 'text',
            text: 'antes <img src=x onerror="alert(1)"> <script>alert(2)</script> después',
          }),
        ]}
        liveText={null}
        running={false}
        queuedCount={0}
      />,
    );
    await screen.findByText(/después/, undefined, { timeout: 5000 });
    await waitFor(() => expect(container.querySelector('.md p')).not.toBeNull(), {
      timeout: 5000,
    });
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
  });

  it('opens links outside the app without referrer', async () => {
    const { container } = render(
      <ChatStream
        messages={[message(1, 'assistant', { kind: 'text', text: '[docs](https://example.com)' })]}
        liveText={null}
        running={false}
        queuedCount={0}
      />,
    );
    await waitFor(() => expect(container.querySelector('a')).not.toBeNull(), { timeout: 5000 });
    const link = container.querySelector('a');
    expect(link?.getAttribute('target')).toBe('_blank');
    expect(link?.getAttribute('rel')).toContain('noopener');
  });

  it('says how many messages are queued', () => {
    render(<ChatStream messages={[]} liveText={null} running queuedCount={2} />);
    expect(screen.getByText('2 mensajes en cola')).toBeTruthy();
  });
});

describe('ToolCard', () => {
  const tool = {
    kind: 'tool' as const,
    toolUseId: 'x',
    name: 'Bash',
    summary: 'npm test',
    input: { command: 'npm test' },
  };

  it('shows a running tool', () => {
    render(<ToolCard tool={{ ...tool, result: null }} />);
    expect(screen.getByText('Bash')).toBeTruthy();
    expect(screen.getByText('npm test')).toBeTruthy();
    expect(screen.getByText('en curso')).toBeTruthy();
  });

  it('shows the output and says when it was cut', () => {
    render(
      <ToolCard tool={{ ...tool, result: { isError: true, output: 'falló', truncated: true } }} />,
    );
    expect(screen.getByText('con error')).toBeTruthy();
    expect(screen.getByText('falló')).toBeTruthy();
    expect(screen.getByText(/Salida recortada/)).toBeTruthy();
  });

  it('shows the screenshots without opening the card, and one opens full size', () => {
    const id = '0b5f8a3c-1d2e-4f60-8a7b-9c0d1e2f3a4b';
    render(
      <ToolCard
        tool={{
          ...tool,
          name: 'mcp__browser__browser_take_screenshot',
          result: {
            isError: false,
            output: 'ok',
            truncated: false,
            images: [{ id, mediaType: 'image/png' }],
          },
        }}
      />,
    );
    expect(screen.getByText('browser · browser_take_screenshot')).toBeTruthy();
    const thumb = screen.getByAltText(/Captura 1 de/) as HTMLImageElement;
    expect(thumb.getAttribute('src')).toBe(`/api/tool-images/${id}`);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Ver en grande/ }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.querySelector('img')?.getAttribute('src')).toBe(`/api/tool-images/${id}`);
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('Composer', () => {
  const setup = (running = false) => {
    const onSend = vi.fn();
    const onStop = vi.fn();
    render(<Composer disabled={false} running={running} onSend={onSend} onStop={onStop} />);
    return { onSend, onStop, box: screen.getByLabelText('Mensaje para Claude') };
  };

  it('sends with Enter on a keyboard and clears the box; Shift+Enter does not send', () => {
    const { onSend, box } = setup();
    fireEvent.change(box, { target: { value: 'hola' } });
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledWith('hola');
    expect((box as HTMLTextAreaElement).value).toBe('');
  });

  it('does not send blank text', () => {
    const { onSend, box } = setup();
    fireEvent.change(box, { target: { value: '   ' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Enviar') as HTMLButtonElement).disabled).toBe(true);
  });

  it('offers Stop while a turn runs and the box is empty', () => {
    const { onStop, box } = setup(true);
    fireEvent.click(screen.getByLabelText('Detener'));
    expect(onStop).toHaveBeenCalled();
    fireEvent.change(box, { target: { value: 'otro' } });
    expect(screen.queryByLabelText('Detener')).toBeNull();
    expect(screen.getByLabelText('Enviar')).toBeTruthy();
  });
});

describe('ChatPanel of a failed project', () => {
  const failed: ProjectDto = {
    id: 'p1',
    slug: 'tienda',
    name: 'Tienda',
    repoUrl: 'https://github.com/acme/tienda',
    previewBranch: 'main',
    coolifyAppUuid: null,
    workflowMode: 'spec',
    status: 'error',
    statusDetail: 'git clone falló: repo vacío',
    createdAt: '',
    repos: [],
  };

  it('shows the error and deletes the project on request', async () => {
    const remove = vi.fn(() => Promise.resolve());
    render(<ChatPanel project={failed} onRemoveFailed={remove} />);
    expect(screen.getByText('git clone falló: repo vacío')).toBeTruthy();
    fireEvent.click(screen.getByText('Eliminar y volver a intentar'));
    expect(remove).toHaveBeenCalledWith('p1');
    expect(await screen.findByText('Eliminando…')).toBeTruthy();
  });

  it('shows the server message if the delete fails', async () => {
    const remove = vi.fn(() =>
      Promise.reject(new ApiError(409, 'project_not_failed', 'Solo se puede eliminar…', {})),
    );
    render(<ChatPanel project={failed} onRemoveFailed={remove} />);
    fireEvent.click(screen.getByText('Eliminar y volver a intentar'));
    expect((await screen.findByRole('alert')).textContent).toBe('Solo se puede eliminar…');
    expect(screen.getByText('Eliminar y volver a intentar')).toBeTruthy();
  });
});

describe('ChangesPanel', () => {
  const ready: ProjectDto = {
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
  const summary = {
    base: 'a'.repeat(40),
    version: 'v1',
    additions: 1,
    deletions: 1,
    files: [
      {
        path: 'a.txt',
        oldPath: null,
        status: 'modified',
        additions: 1,
        deletions: 1,
        binary: false,
        untracked: false,
      },
    ],
  };
  const patch = `diff --git a/a.txt b/a.txt
--- a/a.txt
+++ b/a.txt
@@ -1 +1 @@
-<b>viejo</b>
+nuevo
`;

  afterEach(() => vi.unstubAllGlobals());

  it('lists the files and shows their patch as text, never HTML', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        Promise.resolve(
          new Response(
            JSON.stringify(
              url.includes('/diff/file')
                ? { path: 'a.txt', patch, binary: false, truncated: false }
                : summary,
            ),
            { status: 200 },
          ),
        ),
      ),
    );
    const { container } = render(<ChangesPanel project={ready} layout="unified" />);
    expect(await screen.findByText('a.txt')).toBeTruthy();
    expect(await screen.findByText('<b>viejo</b>')).toBeTruthy();
    expect(screen.getByText('nuevo')).toBeTruthy();
    expect(container.querySelector('b')).toBeNull();
  });

  it('follows diff_updated from the chat socket', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify({ ...summary, files: [], additions: 0, deletions: 0 })),
        ),
      ),
    );
    render(<ChangesPanel project={ready} layout="split" />);
    expect(await screen.findByText('Sin cambios')).toBeTruthy();
    notifyDiff('otro', summary as never);
    notifyDiff('p1', {
      ...summary,
      files: [{ ...summary.files[0], binary: true, path: 'logo.png' }],
    } as never);
    expect(await screen.findByText('logo.png')).toBeTruthy();
  });

  it('discards only after confirming, sending the reviewed version', async () => {
    const calls: { url: string; body: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        const empty = { ...summary, version: 'v2', files: [], additions: 0, deletions: 0 };
        const body = url.endsWith('/discard')
          ? empty
          : url.includes('/diff/file')
            ? { path: 'a.txt', patch, binary: false, truncated: false }
            : summary;
        return Promise.resolve(new Response(JSON.stringify(body)));
      }),
    );
    render(<ChangesPanel project={ready} layout="unified" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Descartar' }));
    const dialog = screen.getByRole('alertdialog');
    expect(dialog.textContent).toContain('1 archivo');
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(calls.some((c) => c.url.endsWith('/discard'))).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Descartar' }));
    const confirm = screen.getAllByRole('button', { name: 'Descartar' }).at(-1);
    if (!confirm) throw new Error('no confirm button');
    fireEvent.click(confirm);
    expect(await screen.findByText('Sin cambios')).toBeTruthy();
    expect(calls.find((c) => c.url.endsWith('/discard'))?.body).toEqual({ version: 'v1' });
  });
});

describe('PublishButton', () => {
  const project: ProjectDto = {
    id: 'p1',
    slug: 'tienda',
    name: 'Tienda',
    repoUrl: 'https://github.com/acme/tienda.git',
    previewBranch: 'preview',
    coolifyAppUuid: null,
    workflowMode: 'chat',
    status: 'ready',
    statusDetail: null,
    createdAt: '',
    repos: [],
  };
  const diff = {
    base: 'a'.repeat(40),
    version: 'v7',
    additions: 2,
    deletions: 0,
    files: [
      {
        path: 'a.txt',
        oldPath: null,
        status: 'modified',
        additions: 2,
        deletions: 0,
        binary: false,
        untracked: false,
      },
    ],
  };
  afterEach(() => vi.unstubAllGlobals());

  it('suggests a message, lets it be edited, and publishes the reviewed version', async () => {
    const posts: { url: string; body: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          posts.push({ url, body: init.body ? JSON.parse(String(init.body)) : undefined });
        }
        const body = url.endsWith('/suggestion')
          ? { message: 'feat: sugerido' }
          : url.endsWith('/publish')
            ? {
                commit: 'b'.repeat(40),
                branch: 'preview',
                diff: { ...diff, version: 'v8', files: [], additions: 0 },
              }
            : diff;
        return Promise.resolve(new Response(JSON.stringify(body)));
      }),
    );
    render(<PublishButton project={project} />);
    const open = await screen.findByRole('button', { name: 'Publicar' });
    await waitFor(() => expect((open as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(open);
    const box = screen.getByLabelText('Mensaje del commit');
    await waitFor(() => expect((box as HTMLTextAreaElement).value).toBe('feat: sugerido'));
    fireEvent.change(box, { target: { value: 'feat: editado' } });
    const submit = screen.getAllByRole('button', { name: 'Publicar' }).at(-1);
    if (!submit) throw new Error('no submit');
    fireEvent.click(submit);
    expect(
      await screen.findByText(/Publicado en preview \(bbbbbbb\)/, { selector: 'p:not(.sr-only)' }),
    ).toBeTruthy();
    expect(posts.find((p) => p.url.endsWith('/publish'))?.body).toEqual({
      version: 'v7',
      message: 'feat: editado',
    });
    // The published diff is empty: nothing left to publish.
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Publicar' }) as HTMLButtonElement).disabled).toBe(
        true,
      ),
    );
  });

  it('is off without changes and keeps the dialog open with the server error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        Promise.resolve(
          url.endsWith('/publish')
            ? new Response(
                JSON.stringify({ error: 'preview_diverged', message: 'La rama diverge.' }),
                { status: 409 },
              )
            : url.endsWith('/suggestion')
              ? new Response(JSON.stringify({ error: 'suggest_failed', message: 'x' }), {
                  status: 502,
                })
              : new Response(JSON.stringify(diff)),
        ),
      ),
    );
    render(<PublishButton project={project} />);
    const open = await screen.findByRole('button', { name: 'Publicar' });
    await waitFor(() => expect((open as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(open);
    const box = screen.getByLabelText('Mensaje del commit');
    await waitFor(() => expect(screen.queryByText('Pidiendo una sugerencia a Claude…')).toBeNull());
    expect((box as HTMLTextAreaElement).value).toBe('');
    fireEvent.change(box, { target: { value: 'fix: algo' } });
    const submit = screen.getAllByRole('button', { name: 'Publicar' }).at(-1);
    if (!submit) throw new Error('no submit');
    fireEvent.click(submit);
    expect((await screen.findByRole('alert')).textContent).toBe('La rama diverge.');
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});

describe('Preview', () => {
  const project: ProjectDto = {
    id: 'p1',
    slug: 'tienda',
    name: 'Tienda',
    repoUrl: 'https://github.com/acme/tienda.git',
    previewBranch: 'preview',
    coolifyAppUuid: 'app1',
    workflowMode: 'chat',
    status: 'ready',
    statusDetail: null,
    createdAt: '',
    repos: [],
  };
  const deploy = (state: string, extra: Record<string, unknown> = {}) => ({
    state,
    url: 'https://tienda.example.com/',
    commit: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
    updatedAt: null,
    message: null,
    ...extra,
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('shows the state and opens the preview in a new tab', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(JSON.stringify(deploy('running'))))),
    );
    render(<PreviewPanel project={project} />);
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('En línea'));
    const link = screen.getByRole('link', { name: 'Abrir preview' });
    expect(link.getAttribute('href')).toBe('https://tienda.example.com/');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(screen.getByText('a1b2c3d')).toBeTruthy();
  });

  it('asks again while building and follows deploy_status', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const answers = [deploy('building'), deploy('building')];
    const fetch = vi.fn((url: string) =>
      Promise.resolve(
        new Response(
          JSON.stringify(
            url.includes('/deploy')
              ? (answers.shift() ?? deploy('running'))
              : { configured: false, config: null },
          ),
        ),
      ),
    );
    vi.stubGlobal('fetch', fetch);
    // The card also asks for the database and the list of publishes: only the deploy counts here.
    const deployCalls = () =>
      fetch.mock.calls.filter(([url]) => String(url).includes('/deploy')).length;
    render(<PreviewPanel project={project} />);
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Construyendo'));
    await vi.advanceTimersByTimeAsync(5_000);
    await waitFor(() => expect(deployCalls()).toBe(2));
    notifyDeploy('p1', deploy('failed') as never);
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Falló'));
    // Failed is final: no more polling.
    const calls = deployCalls();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(deployCalls()).toBe(calls);
  });

  it('explains a project without Coolify, and the desktop chip links when there is a URL', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(
            JSON.stringify(
              deploy('unconfigured', {
                url: null,
                commit: null,
                message: 'Este proyecto no tiene una app de Coolify asociada.',
              }),
            ),
          ),
        ),
      ),
    );
    render(<PreviewPanel project={{ ...project, coolifyAppUuid: null }} />);
    expect(
      await screen.findByText('Este proyecto no tiene una app de Coolify asociada.'),
    ).toBeTruthy();
    cleanup();
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(JSON.stringify(deploy('running'))))),
    );
    render(<DeployChip projectId="p1" />);
    const chip = await screen.findByRole('link', { name: /Preview:.*En línea/ });
    expect(chip.getAttribute('href')).toBe('https://tienda.example.com/');
  });
});

describe('ArchiveButton', () => {
  const project: ProjectDto = {
    id: 'p1',
    slug: 'tienda',
    name: 'Tienda',
    repoUrl: 'https://github.com/acme/tienda.git',
    previewBranch: 'preview',
    coolifyAppUuid: null,
    workflowMode: 'chat',
    status: 'ready',
    statusDetail: null,
    createdAt: '',
    repos: [],
  };
  const diff = (files: number) => ({
    base: 'a'.repeat(40),
    version: 'v1',
    additions: files,
    deletions: 0,
    files: Array.from({ length: files }, (_, i) => ({
      path: `f${i}.txt`,
      oldPath: null,
      status: 'modified',
      additions: 1,
      deletions: 0,
      binary: false,
      untracked: false,
    })),
  });
  afterEach(() => vi.unstubAllGlobals());

  it('warns about unpublished changes and archives on confirm', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(JSON.stringify(diff(2))))),
    );
    const onArchive = vi.fn(() => Promise.resolve());
    render(<ArchiveButton project={project} onArchive={onArchive} />);
    fireEvent.click(screen.getByRole('button', { name: 'Archivar proyecto' }));
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    expect((await screen.findByRole('note')).textContent).toContain(
      '2 archivos con cambios sin publicar',
    );
    // Cancel has the focus: archiving is never one tap away.
    expect(document.activeElement?.textContent).toBe('Cancelar');
    fireEvent.click(screen.getByRole('button', { name: 'Archivar' }));
    await waitFor(() => expect(onArchive).toHaveBeenCalledWith('p1'));
  });

  it('says nothing about changes when there are none, and shows the server error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(JSON.stringify(diff(0))))),
    );
    const onArchive = vi.fn(() =>
      Promise.reject(new ApiError(409, 'project_busy', 'Claude está trabajando.', null)),
    );
    render(<ArchiveButton project={project} onArchive={onArchive} />);
    fireEvent.click(screen.getByRole('button', { name: 'Archivar proyecto' }));
    await waitFor(() => expect(screen.queryByText('Revisando cambios…')).toBeNull());
    expect(screen.queryByRole('note')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Archivar' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Claude está trabajando.');
    expect(screen.getByRole('alertdialog')).toBeTruthy();
  });

  it('is not offered for a project that is not ready', () => {
    render(
      <ArchiveButton
        project={{ ...project, status: 'creating' }}
        onArchive={() => Promise.resolve()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Archivar proyecto' })).toBeNull();
  });
});

describe('DeleteProjectButton', () => {
  const project: ProjectDto = {
    id: 'p1',
    slug: 'tienda',
    name: 'Tienda',
    repoUrl: 'https://github.com/acme/tienda.git',
    previewBranch: 'preview',
    coolifyAppUuid: null,
    workflowMode: 'chat',
    status: 'ready',
    statusDetail: null,
    createdAt: '',
    repos: [],
  };

  it('only deletes after the name is typed, and says what stays outside', async () => {
    const onDelete = vi.fn(() => Promise.resolve());
    render(<DeleteProjectButton project={project} onDelete={onDelete} />);
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar proyecto' }));
    expect(screen.getByRole('alertdialog').textContent).toContain('No se puede deshacer');
    expect(screen.getByRole('alertdialog').textContent).toContain('GitHub y las apps de Coolify');
    const confirm = screen.getByRole('button', { name: 'Eliminar para siempre' });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(confirm);
    expect(onDelete).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'tienda' } });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Tienda' } });
    expect((confirm as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() => expect(onDelete).toHaveBeenCalledWith('p1', 'Tienda'));
  });

  it('shows the server error and keeps the dialog open', async () => {
    const onDelete = vi.fn(() =>
      Promise.reject(new ApiError(409, 'project_busy', 'Claude está trabajando.', null)),
    );
    render(<DeleteProjectButton project={project} onDelete={onDelete} />);
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar proyecto' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Tienda' } });
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar para siempre' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Claude está trabajando.');
    expect(screen.getByRole('alertdialog')).toBeTruthy();
  });

  it('is not offered while the project is being created', () => {
    render(<DeleteProjectButton project={{ ...project, status: 'creating' }} onDelete={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Eliminar proyecto' })).toBeNull();
  });
});
