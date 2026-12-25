// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { FileContent, FileEntry, ProjectDto } from '@devpod/shared';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FilesPanel, filesRoute, resetFiles } from './components/FilesPanel.js';
import { highlightLines } from './files/highlight.js';
import { downloadUrl } from './hooks/useFiles.js';
import { languageOf, parseTable, resolveLink, separatorOf } from './files/kinds.js';
import { notifyDiff } from './projectEvents.js';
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

let folders: Record<string, FileEntry[]>;
let files: Record<string, FileContent>;
let asked: string[];

const text = (path: string, value: string): FileContent => ({
  kind: 'text',
  path,
  size: value.length,
  text: value,
  truncated: false,
  editable: true,
  version: `v-${value.length}`,
});

beforeEach(() => {
  resetFiles();
  asked = [];
  folders = {
    '': [
      { name: 'docs', type: 'dir' },
      { name: 'a.ts', type: 'file' },
      { name: 'fuera', type: 'blocked' },
    ],
    docs: [{ name: 'guia.md', type: 'file' }],
  };
  files = {
    'a.ts': text('a.ts', 'const uno = 1;\n'),
    'docs/guia.md': text('docs/guia.md', '# Guía\n\n[código](../a.ts) y [web](https://x.dev)'),
  };
  vi.stubGlobal('fetch', (url: string) => {
    const { pathname, searchParams } = new URL(url, 'http://x');
    const path = searchParams.get('path') ?? '';
    asked.push(`${pathname.endsWith('/content') ? 'file' : 'dir'}:${path}`);
    const body = pathname.endsWith('/content')
      ? files[path]
      : folders[path] && { path, entries: folders[path], truncated: false };
    return Promise.resolve(
      body
        ? Response.json(body)
        : Response.json({ error: 'file_not_found', message: 'Ya no está.' }, { status: 404 }),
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

describe('FilesPanel', () => {
  it('reads a folder when it opens, and shows Markdown rendered or as code', async () => {
    render(<Panel />);
    const docs = await screen.findByRole('button', { name: 'docs' });
    expect(asked).toEqual(['dir:']);
    expect((screen.getByRole('button', { name: 'fuera' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.click(docs);
    expect(docs.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(await screen.findByRole('button', { name: 'guia.md' }));

    expect(await screen.findByRole('heading', { name: 'Guía' }, { timeout: 5000 })).toBeTruthy();
    // A link to another file of the project stays in the explorer.
    expect(screen.getByRole('link', { name: 'código' }).getAttribute('href')).toBe(
      '#/p/p1/files/a.ts',
    );
    expect(screen.getByRole('link', { name: 'web' }).getAttribute('target')).toBe('_blank');
    fireEvent.click(screen.getByRole('button', { name: 'Código' }));
    expect(await screen.findByText(/\[código\]|# Guía/)).toBeTruthy();
    // Changing tabs and coming back keeps the file.
    expect(filesRoute('p1')).toMatchObject({ tab: 'files', file: 'docs/guia.md' });
    fireEvent.click(screen.getByRole('button', { name: 'Volver a los archivos' }));
    expect(filesRoute('p1')).toEqual({ name: 'project', projectId: 'p1', tab: 'files' });
  });

  it('a file from the URL opens its folders, and a finished turn reloads it', async () => {
    const { container } = render(<Panel file="docs/guia.md" />);
    await screen.findByRole('button', { name: 'guia.md' });
    await screen.findByRole('heading', { name: 'Guía' });
    files['docs/guia.md'] = text('docs/guia.md', '# Nueva');
    act(() => notifyDiff('p1', { base: '', version: '2', files: [], additions: 0, deletions: 0 }));
    await waitFor(() => expect(container.querySelector('h1')?.textContent).toBe('Nueva'));
  });

  it('images, SVG and tables have their own view; the rest says why not', async () => {
    files = {
      'a.png': { kind: 'image', path: 'a.png', size: 3, mediaType: 'image/png', data: 'AAAA' },
      'b.svg': text('b.svg', '<svg onload="alert(1)"/>'),
      'c.csv': text('c.csv', 'nombre,precio\n"Pan, integral",10'),
      'd.bin': { kind: 'binary', path: 'd.bin', size: 2048, reason: 'binary' },
    };
    const { rerender } = render(<Panel key="1" file="a.png" />);
    expect((await screen.findByAltText('a.png')).getAttribute('src')).toBe(
      'data:image/png;base64,AAAA',
    );
    rerender(<Panel key="2" file="b.svg" />);
    expect((await screen.findByAltText('b.svg')).getAttribute('src')).toMatch(
      /^data:image\/svg\+xml/,
    );
    rerender(<Panel key="3" file="c.csv" />);
    expect(await screen.findByRole('columnheader', { name: 'precio' })).toBeTruthy();
    expect(screen.getByRole('cell', { name: 'Pan, integral' })).toBeTruthy();
    rerender(<Panel key="4" file="d.bin" />);
    expect(await screen.findByText('Es un archivo binario.')).toBeTruthy();
    expect(screen.getByText('2 KB')).toBeTruthy();
    rerender(<Panel key="5" file="nope.ts" />);
    expect(await screen.findByText('Ya no está.')).toBeTruthy();
  });
});

describe('highlightLines', () => {
  it('colors each line on its own and never lets the file add HTML', () => {
    const lines = highlightLines('/* uno\ndos */\nconst a = "<img src=x>";\n', 'ts');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe('<span class="hljs-comment">/* uno</span>');
    expect(lines[1]).toBe('<span class="hljs-comment">dos */</span>');
    expect(lines[2]).toContain('&lt;img src=x&gt;');
    expect(highlightLines('<script>&', 'desconocido')).toEqual(['&lt;script&gt;&amp;']);
  });

  it('every language the names map to exists', () => {
    for (const name of [
      'a.tsx',
      'a.mjs',
      'a.py',
      'a.go',
      'a.rs',
      'a.kt',
      'a.vue',
      'a.yml',
      'a.toml',
      'a.jsonl',
      'a.sh',
      'a.sql',
      'a.css',
      'a.html',
      'a.gradle',
      'a.bat',
      'Dockerfile',
      'Makefile',
      '.env.example',
    ]) {
      const sample =
        'if x = "1" # 2\nFROM a\nlet b: 1\n[t]\n<a b="c">\necho 3\n{"k": 1}\ntarget: dep';
      expect(highlightLines(sample, languageOf(name)).join(''), name).toContain('hljs-');
    }
  });
});

describe('file kinds', () => {
  it('parses tables with quotes and finds the separator', () => {
    expect(parseTable('a,"b ""x"", c"\r\n1,"l1\nl2"\r\n', ',')).toEqual([
      ['a', 'b "x", c'],
      ['1', 'l1\nl2'],
    ]);
    expect(separatorOf('x.csv', 'a;b;c\n1,2')).toBe(';');
    expect(separatorOf('x.tsv', 'a,b')).toBe('\t');
  });

  it('resolves links of a Markdown file inside the project only', () => {
    expect(resolveLink('docs/a/b.md', '../c.md#parte')).toBe('docs/c.md');
    expect(resolveLink('docs/b.md', '/README.md')).toBe('README.md');
    expect(resolveLink('b.md', 'mi%20foto.png')).toBe('mi foto.png');
    for (const href of ['#x', 'https://x.dev', 'mailto:a@b.c', '//x.dev/a', '../../fuera', '%E0']) {
      expect(resolveLink('docs/b.md', href), href).toBeNull();
    }
  });
});

describe('downloading a file (F25)', () => {
  it('builds the address with the path encoded', () => {
    expect(downloadUrl('p 1', 'docs/guía y más.md')).toBe(
      '/api/projects/p%201/files/download?path=docs%2Fgu%C3%ADa%20y%20m%C3%A1s.md',
    );
  });

  it('every file of the tree has a download link at the end of its row, and folders do not', async () => {
    render(<Panel />);
    await screen.findByRole('button', { name: 'a.ts' });
    const link = screen.getByRole('link', { name: 'Descargar a.ts' }) as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/api/projects/p1/files/download?path=a.ts');
    expect(link.getAttribute('download')).toBe('a.ts');
    // The link sits in the same row as the file, after its button.
    const row = screen.getByRole('button', { name: 'a.ts' }).parentElement;
    expect(row?.lastElementChild).toBe(link);
    // A folder and a blocked link have none.
    expect(screen.queryByRole('link', { name: /Descargar docs/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /Descargar fuera/ })).toBeNull();
    expect(screen.getAllByRole('link', { name: /Descargar/ })).toHaveLength(1);
  });

  it('a file inside a folder is downloaded by its full path, and the link does not open it', async () => {
    render(<Panel />);
    fireEvent.click(await screen.findByRole('button', { name: 'docs' }));
    await screen.findByRole('button', { name: 'guia.md' });
    const link = screen.getByRole('link', { name: 'Descargar guia.md' }) as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/api/projects/p1/files/download?path=docs%2Fguia.md');
    expect(link.getAttribute('download')).toBe('guia.md');
    // Pressing it reads nothing: the file is not opened in the viewer.
    const before = asked.length;
    fireEvent.click(link);
    expect(asked.length).toBe(before);
    expect(screen.queryByRole('region', { name: 'Archivo docs/guia.md' })).toBeNull();
  });

  it('the open file has its own download button, with its name', async () => {
    render(<Panel file="a.ts" />);
    const view = await screen.findByRole('region', { name: 'Archivo a.ts' });
    const link = await within(view).findByRole('link', { name: 'Descargar a.ts' });
    // The tree has its own link for the same file: two ways to the same download.
    expect(screen.getAllByRole('link', { name: 'Descargar a.ts' })).toHaveLength(2);
    expect(link.getAttribute('href')).toBe('/api/projects/p1/files/download?path=a.ts');
  });

  it('there is no download button for a file that could not be opened', async () => {
    render(<Panel file="nada.ts" />);
    await screen.findByText('No se pudo abrir el archivo');
    expect(screen.queryByRole('link', { name: 'Descargar nada.ts' })).toBeNull();
  });
});
