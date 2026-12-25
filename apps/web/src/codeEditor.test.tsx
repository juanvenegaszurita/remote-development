// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CodeEditor, { lineBreakOf } from './files/CodeEditor.js';
import { languageExtension } from './files/cmLanguages.js';

afterEach(cleanup);

describe('lineBreakOf', () => {
  it('is CRLF only when every break is CRLF', () => {
    expect(lineBreakOf('a\r\nb\r\n')).toBe('\r\n');
    expect(lineBreakOf('a\nb\n')).toBe('\n');
    expect(lineBreakOf('a\r\nb\n')).toBe('\n');
    expect(lineBreakOf('sin saltos')).toBe('\n');
  });
});

describe('languageExtension', () => {
  it('finds the pack by extension, and has none for the rest', async () => {
    expect(await languageExtension('src/a.ts')).not.toBeNull();
    expect(await languageExtension('a.json')).not.toBeNull();
    expect(await languageExtension('README.md')).not.toBeNull();
    expect(await languageExtension('Dockerfile')).toBeNull();
    expect(await languageExtension('notas.txt')).toBeNull();
    expect(await languageExtension('.env')).toBeNull();
  });
});

describe('CodeEditor with the real CodeMirror', () => {
  it('shows the text with its line numbers and status bar', async () => {
    const onChange = vi.fn();
    const { container } = render(
      <CodeEditor
        path="a.ts"
        initialText={'const a = 1;\r\nconst b = 2;\r\n'}
        onChange={onChange}
        onSave={vi.fn()}
      />,
    );
    await waitFor(() => expect(container.querySelector('.cm-content')).not.toBeNull());
    expect(container.querySelector('.cm-content')?.textContent).toContain('const a = 1;');
    expect(container.querySelector('.cm-lineNumbers')).not.toBeNull();
    expect(screen.getByText('CRLF')).toBeTruthy();
    expect(screen.getByText('UTF-8')).toBeTruthy();
    expect(screen.getByText('Ln 1, Col 1')).toBeTruthy();
    // Opening the file is not a change.
    expect(onChange).not.toHaveBeenCalled();
  });
});
