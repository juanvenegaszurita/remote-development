// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { FileContent, ProjectDto } from '@devpod/shared';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FilesPanel, resetFiles } from './components/FilesPanel.js';
import type { Route } from './route.js';

// CodeMirror needs a real layout engine: here the editor is a text box with the same props.
vi.mock('./files/CodeEditor.js', () => ({
  default: (props: {
    initialText: string;
    onChange: (text: string) => void;
    onSave: () => void;
  }) => (
    <textarea
      aria-label="Editor"
      defaultValue={props.initialText}
      onChange={(event) => props.onChange(event.target.value)}
      onKeyDown={(event) => event.key === 's' && event.ctrlKey && props.onSave()}
    />
  ),
}));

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

type TextFile = Extract<FileContent, { kind: 'text' }>;
let files: Record<string, FileContent>;
let puts: Array<{ path: string; text: string; version: string; force?: boolean }>;
/** What the next save answers, if not a success. */
let failure: { status: number; error: string; message: string } | null;
let counter: number;

const text = (path: string, value: string, editable = true): TextFile => ({
  kind: 'text',
  path,
  size: value.length,
  text: value,
  truncated: !editable && value.length > 100,
  editable,
  version: 'v1',
});

beforeEach(() => {
  resetFiles();
  puts = [];
  failure = null;
  counter = 1;
  files = {
    'a.ts': text('a.ts', 'const uno = 1;\n'),
    'b.ts': text('b.ts', 'const dos = 2;\n'),
    'lock.json': text('lock.json', 'x'.repeat(200), false),
    'a.png': { kind: 'image', path: 'a.png', size: 3, mediaType: 'image/png', data: 'AAAA' },
  };
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(url, 'http://x');
    const path = searchParams.get('path') ?? '';
    if (init?.method === 'PUT') {
      const body = JSON.parse(String(init.body)) as (typeof puts)[number];
      puts.push(body);
      if (failure) {
        const { status, ...rest } = failure;
        return Promise.resolve(Response.json(rest, { status }));
      }
      counter += 1;
      files[body.path] = { ...text(body.path, body.text), version: `v${counter}` };
      return Promise.resolve(
        Response.json({ path: body.path, size: body.text.length, version: `v${counter}` }),
      );
    }
    if (pathname.endsWith('/content')) {
      const found = files[path];
      return Promise.resolve(
        found
          ? Response.json(found)
          : Response.json({ error: 'file_not_found', message: 'Ya no está.' }, { status: 404 }),
      );
    }
    return Promise.resolve(
      Response.json({
        path: '',
        entries: Object.keys(files).map((name) => ({ name, type: 'file' })),
        truncated: false,
      }),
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

const edit = async (path: string) => {
  const view = render(<Panel file={path} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Editar' }));
  const editor = (await screen.findByLabelText('Editor')) as HTMLTextAreaElement;
  return { ...view, editor };
};
const type = (editor: HTMLTextAreaElement, value: string) =>
  fireEvent.change(editor, { target: { value } });

describe('editing a file (F26)', () => {
  it('only a text file that can be edited has the Editar button', async () => {
    const { rerender } = render(<Panel key="1" file="a.ts" />);
    expect(await screen.findByRole('button', { name: 'Editar' })).toBeTruthy();
    rerender(<Panel key="2" file="lock.json" />);
    await screen.findByRole('region', { name: 'Archivo lock.json' });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Editar' })).toBeNull());
    rerender(<Panel key="3" file="a.png" />);
    await screen.findByAltText('a.png');
    expect(screen.queryByRole('button', { name: 'Editar' })).toBeNull();
  });

  it('opens the editor with the text, and saving sends it with the version it was opened at', async () => {
    const { editor } = await edit('a.ts');
    expect(editor.value).toBe('const uno = 1;\n');
    const save = screen.getByRole('button', { name: 'Guardar' }) as HTMLButtonElement;
    // Nothing to save until something changes.
    expect(save.disabled).toBe(true);
    expect(screen.queryByRole('img', { name: 'Cambios sin guardar' })).toBeNull();

    type(editor, 'const uno = 11;\n');
    expect(screen.getByRole('img', { name: 'Cambios sin guardar' })).toBeTruthy();
    expect(save.disabled).toBe(false);
    fireEvent.click(save);

    await screen.findByText(/Guardado\. El cambio aparece en la pestaña Cambios/);
    expect(puts).toEqual([{ path: 'a.ts', text: 'const uno = 11;\n', version: 'v1' }]);
    expect(screen.queryByRole('img', { name: 'Cambios sin guardar' })).toBeNull();
    expect(save.disabled).toBe(true);

    // The next save starts from the version the server answered.
    type(editor, 'const uno = 12;\n');
    fireEvent.click(save);
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1]).toMatchObject({ version: 'v2' });
  });

  it('Ctrl+S in the editor saves too', async () => {
    const { editor } = await edit('a.ts');
    type(editor, 'x\n');
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    await waitFor(() => expect(puts).toHaveLength(1));
  });

  it('a file that changed meanwhile is not overwritten unless the user chooses to', async () => {
    const { editor } = await edit('a.ts');
    type(editor, 'mine\n');
    failure = {
      status: 409,
      error: 'file_changed',
      message: 'El archivo cambió en el proyecto desde que lo abriste.',
    };
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      expect.stringContaining('cambió en el proyecto'),
    );
    expect(puts[0]?.force).toBeUndefined();
    // The text is still there.
    expect(editor.value).toBe('mine\n');

    failure = null;
    fireEvent.click(screen.getByRole('button', { name: 'Guardar de todos modos' }));
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1]).toMatchObject({ text: 'mine\n', force: true });
    await screen.findByText(/Guardado\./);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('"Descartar lo mío" closes the editor and shows the file as it is now', async () => {
    const { editor } = await edit('a.ts');
    type(editor, 'mine\n');
    failure = { status: 409, error: 'file_changed', message: 'Cambió.' };
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Descartar lo mío' }));
    expect(screen.queryByLabelText('Editor')).toBeNull();
    expect(screen.getByRole('button', { name: 'Editar' })).toBeTruthy();
  });

  it('while Claude works the save says so and keeps what was typed', async () => {
    const { editor } = await edit('a.ts');
    type(editor, 'mine\n');
    failure = {
      status: 409,
      error: 'project_busy',
      message: 'Claude está trabajando en este proyecto. Guarda cuando termine.',
    };
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByText(/Claude está trabajando en este proyecto/)).toBeTruthy();
    // No "save anyway" for this: just try again later.
    expect(screen.queryByRole('button', { name: 'Guardar de todos modos' })).toBeNull();
    expect(editor.value).toBe('mine\n');
    failure = null;
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await screen.findByText(/Guardado\./);
  });

  it('closing without changes is immediate; with changes it asks first', async () => {
    const { editor } = await edit('a.ts');
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
    expect(screen.queryByLabelText('Editor')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
    type(await screen.findByLabelText('Editor'), 'otro\n');
    expect(editor).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    // Keep editing: the dialog goes, the text stays.
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancelar' }),
    );
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect((screen.getByLabelText('Editor') as HTMLTextAreaElement).value).toBe('otro\n');

    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Descartar' }));
    expect(screen.queryByLabelText('Editor')).toBeNull();
    expect(puts).toEqual([]);
  });

  it('unsaved text survives going to another file and coming back, and only then', async () => {
    const { editor } = await edit('a.ts');
    type(editor, 'sin guardar\n');
    // To another file...
    fireEvent.click(screen.getByRole('button', { name: 'Volver a los archivos' }));
    fireEvent.click(await screen.findByRole('button', { name: 'b.ts' }));
    await screen.findByRole('region', { name: 'Archivo b.ts' });
    expect(screen.queryByLabelText('Editor')).toBeNull();
    // ...and back: the editor reopens with what was typed.
    fireEvent.click(screen.getByRole('button', { name: 'Volver a los archivos' }));
    fireEvent.click(await screen.findByRole('button', { name: 'a.ts' }));
    const back = (await screen.findByLabelText('Editor')) as HTMLTextAreaElement;
    expect(back.value).toBe('sin guardar\n');
    expect(screen.getByRole('img', { name: 'Cambios sin guardar' })).toBeTruthy();
    expect(puts).toEqual([]);

    // Discarded for good: it does not come back.
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Descartar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Volver a los archivos' }));
    fireEvent.click(await screen.findByRole('button', { name: 'a.ts' }));
    await screen.findByRole('button', { name: 'Editar' });
    expect(screen.queryByLabelText('Editor')).toBeNull();
  });

  it('a restored draft whose file changed meanwhile is flagged, and saving asks the server', async () => {
    const first = await edit('a.ts');
    type(first.editor, 'borrador\n');
    first.unmount();
    // Someone else changed the file in the project.
    files['a.ts'] = { ...text('a.ts', 'cambio externo\n'), version: 'v9' };
    render(<Panel file="a.ts" />);
    expect(((await screen.findByLabelText('Editor')) as HTMLTextAreaElement).value).toBe(
      'borrador\n',
    );
    expect(await screen.findByText(/cambió en el proyecto mientras lo editabas/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    // It goes with the version the edits started from, not the new one.
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toMatchObject({ version: 'v1' });
  });

  it('closing the page with unsaved text asks the browser to confirm', async () => {
    const { editor } = await edit('a.ts');
    const clean = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);
    type(editor, 'x\n');
    const dirty = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);
  });
});
