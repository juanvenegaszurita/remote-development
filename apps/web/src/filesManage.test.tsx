// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { FileContent, FileEntry, ProjectDto } from '@devpod/shared';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FilesPanel, resetFiles } from './components/FilesPanel.js';
import { getDraft, hasDraftsUnder, setDraft } from './files/drafts.js';
import type { Route } from './route.js';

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

type Call = { method: string; path?: string; to?: string; type?: string };
let tree: Record<string, FileEntry[]>;
let calls: Call[];
/** What the next change answers, if it is not a success. */
let failure: { status: number; error: string; message: string } | null;

const text = (path: string): FileContent => ({
  kind: 'text',
  path,
  size: 1,
  text: 'x',
  truncated: false,
  editable: true,
  version: 'v1',
});

beforeEach(() => {
  resetFiles();
  calls = [];
  failure = null;
  tree = {
    '': [
      { name: 'src', type: 'dir' },
      { name: 'a.ts', type: 'file' },
      { name: 'fuera', type: 'blocked' },
    ],
    src: [{ name: 'b.ts', type: 'file' }],
  };
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(url, 'http://x');
    const method = init?.method ?? 'GET';
    if (method !== 'GET') {
      const body = init?.body ? (JSON.parse(String(init.body)) as Call) : {};
      calls.push({
        method,
        ...(method === 'DELETE' ? { path: searchParams.get('path') ?? '' } : body),
      });
      if (failure) {
        const { status, ...rest } = failure;
        return Promise.resolve(Response.json(rest, { status }));
      }
      return Promise.resolve(
        Response.json(
          {
            path:
              method === 'PATCH'
                ? (body as Call).to
                : method === 'DELETE'
                  ? searchParams.get('path')
                  : (body as Call).path,
            type: 'file',
          },
          { status: method === 'POST' ? 201 : 200 },
        ),
      );
    }
    const path = searchParams.get('path') ?? '';
    if (pathname.endsWith('/content')) return Promise.resolve(Response.json(text(path)));
    return Promise.resolve(
      tree[path]
        ? Response.json({ path, entries: tree[path], truncated: false })
        : Response.json({ error: 'file_not_found', message: 'No está.' }, { status: 404 }),
    );
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Panel({ file: initial }: { file?: string }) {
  const [file, setFile] = useState(initial);
  const navigate = (route: Route) => setFile(route.name === 'project' ? route.file : undefined);
  return <FilesPanel project={project} file={file} navigate={navigate} />;
}

const menuOf = async (name: string) => {
  fireEvent.click(await screen.findByRole('button', { name: `Más acciones de ${name}` }));
  return screen.getByRole('dialog');
};
const typeIn = (value: string) =>
  fireEvent.change(screen.getByRole('textbox'), { target: { value } });

describe('creating (F28)', () => {
  it('a new file asks for its path, creates it, and opens it', async () => {
    render(<Panel />);
    await screen.findByRole('button', { name: 'a.ts' });
    fireEvent.click(screen.getByRole('button', { name: 'Nuevo archivo' }));
    const submit = screen.getByRole('button', { name: 'Crear' }) as HTMLButtonElement;
    // Nothing to send until there is a name, and a folder alone is not a name.
    expect(submit.disabled).toBe(true);
    typeIn('src/');
    expect(submit.disabled).toBe(true);
    typeIn('/src/nuevo.ts');
    fireEvent.click(submit);
    await waitFor(() =>
      expect(calls).toEqual([{ method: 'POST', path: 'src/nuevo.ts', type: 'file' }]),
    );
    // The dialog closes and the file is open.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByRole('region', { name: 'Archivo src/nuevo.ts' })).toBeTruthy();
  });

  it('a new folder is sent as a folder and does not open anything', async () => {
    render(<Panel />);
    await screen.findByRole('button', { name: 'a.ts' });
    fireEvent.click(screen.getByRole('button', { name: 'Nueva carpeta' }));
    typeIn('docs');
    fireEvent.click(screen.getByRole('button', { name: 'Crear' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', path: 'docs', type: 'dir' }]));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByRole('region', { name: /^Archivo \S/ })).toBeNull();
  });

  it('starts in the folder of the open file, and from a folder menu in that folder', async () => {
    render(<Panel file="src/b.ts" />);
    await screen.findByRole('region', { name: 'Archivo src/b.ts' });
    fireEvent.click(screen.getByRole('button', { name: 'Nuevo archivo' }));
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('src/');
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));

    await menuOf('src');
    fireEvent.click(screen.getByRole('button', { name: 'Nueva carpeta aquí' }));
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('src/');
  });

  it('shows what the server says when it cannot, and keeps the dialog open', async () => {
    render(<Panel />);
    await screen.findByRole('button', { name: 'a.ts' });
    fireEvent.click(screen.getByRole('button', { name: 'Nuevo archivo' }));
    typeIn('a.ts');
    failure = {
      status: 409,
      error: 'already_exists',
      message: 'Ya existe un archivo o carpeta con ese nombre.',
    };
    fireEvent.click(screen.getByRole('button', { name: 'Crear' }));
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'Ya existe un archivo o carpeta con ese nombre.',
    );
    // It can be corrected and sent again.
    failure = null;
    typeIn('c.ts');
    fireEvent.click(screen.getByRole('button', { name: 'Crear' }));
    await waitFor(() => expect(calls).toHaveLength(2));
  });
});

describe('renaming and moving (F28)', () => {
  it('has the whole path in the field, and sends the new one', async () => {
    render(<Panel />);
    await menuOf('a.ts');
    fireEvent.click(screen.getByRole('button', { name: 'Renombrar o mover' }));
    const field = screen.getByRole('textbox') as HTMLInputElement;
    expect(field.value).toBe('a.ts');
    expect((screen.getByRole('button', { name: 'Mover' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    typeIn('src/c.ts');
    fireEvent.click(screen.getByRole('button', { name: 'Mover' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', path: 'a.ts', to: 'src/c.ts' }]));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('the open file follows its new name, also when its folder is the one renamed', async () => {
    render(<Panel file="src/b.ts" />);
    await screen.findByRole('region', { name: 'Archivo src/b.ts' });
    await menuOf('src');
    fireEvent.click(screen.getByRole('button', { name: 'Renombrar o mover' }));
    typeIn('fuente');
    fireEvent.click(screen.getByRole('button', { name: 'Mover' }));
    expect(await screen.findByRole('region', { name: 'Archivo fuente/b.ts' })).toBeTruthy();
  });

  it('unsaved text of what is moved is dropped, and the dialog says so', async () => {
    setDraft('p1', 'src/b.ts', { text: 'sin guardar', base: 'v1' });
    render(<Panel />);
    await menuOf('src');
    fireEvent.click(screen.getByRole('button', { name: 'Renombrar o mover' }));
    expect(screen.getByText(/Tiene cambios sin guardar en el editor: se pierden/)).toBeTruthy();
    typeIn('fuente');
    fireEvent.click(screen.getByRole('button', { name: 'Mover' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    await waitFor(() => expect(hasDraftsUnder('p1', 'src')).toBe(false));
    expect(getDraft('p1', 'src/b.ts')).toBeUndefined();
  });

  it('a protected folder says why and nothing changes', async () => {
    render(<Panel />);
    await menuOf('src');
    fireEvent.click(screen.getByRole('button', { name: 'Renombrar o mover' }));
    typeIn('specs');
    failure = { status: 400, error: 'protected', message: 'Esa carpeta es parte del proyecto.' };
    fireEvent.click(screen.getByRole('button', { name: 'Mover' }));
    expect(await screen.findByText('Esa carpeta es parte del proyecto.')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});

describe('deleting (F28)', () => {
  it('asks first, saying what goes, and nothing is sent until it is confirmed', async () => {
    render(<Panel />);
    await menuOf('src');
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));
    const ask = screen.getByRole('alertdialog');
    expect(within(ask).getByText(/y todo lo que tiene dentro se borran/)).toBeTruthy();
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(calls).toEqual([]);
  });

  it('deletes, and closes the file if it was the open one', async () => {
    render(<Panel file="a.ts" />);
    await screen.findByRole('region', { name: 'Archivo a.ts' });
    // Both the tree and the open file have an "Eliminar" path: this is the tree's row.
    fireEvent.click(screen.getByRole('button', { name: 'Más acciones de a.ts' }));
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Eliminar' }),
    );
    await waitFor(() => expect(calls).toEqual([{ method: 'DELETE', path: 'a.ts' }]));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Archivo a.ts' })).toBeNull());
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('deleting the folder of the open file closes it too', async () => {
    render(<Panel file="src/b.ts" />);
    await screen.findByRole('region', { name: 'Archivo src/b.ts' });
    await menuOf('src');
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Eliminar' }),
    );
    await waitFor(() => expect(screen.queryByRole('region', { name: /^Archivo \S/ })).toBeNull());
  });

  it('while Claude works it says so and the file stays', async () => {
    render(<Panel />);
    await menuOf('a.ts');
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));
    failure = {
      status: 409,
      error: 'project_busy',
      message: 'Claude está trabajando en este proyecto. Guarda cuando termine.',
    };
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Eliminar' }),
    );
    expect(await screen.findByText(/Claude está trabajando en este proyecto/)).toBeTruthy();
    expect(screen.getByRole('alertdialog')).toBeTruthy();
  });

  it('a link that leaves the project has no menu', async () => {
    render(<Panel />);
    await screen.findByRole('button', { name: 'a.ts' });
    expect(screen.queryByRole('button', { name: 'Más acciones de fuera' })).toBeNull();
  });
});
