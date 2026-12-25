// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CodeEditor from './files/CodeEditor.js';
import { SYMBOL_KEYS } from './files/SymbolBar.js';

// happy-dom fires `selectionchange` inside CodeMirror's own update (browsers do it later), which
// only happens when the editor really has the focus: here it never does.
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const open = (initialText = '') => {
  const onChange = vi.fn();
  const view = render(
    <CodeEditor path="a.ts" initialText={initialText} onChange={onChange} onSave={vi.fn()} />,
  );
  const last = () => onChange.mock.calls.at(-1)?.[0] as string | undefined;
  return { ...view, onChange, last };
};
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

describe('the symbol bar above the phone keyboard (F27)', () => {
  it('has the keys programmers look for, each with a name', () => {
    open();
    const bar = screen.getByRole('toolbar', { name: 'Símbolos' });
    for (const key of ['(', ')', '{', '}', '[', ']', '<', '>', '"', "'", '`', ';', ':', '=>']) {
      expect(
        SYMBOL_KEYS.some((k) => k.kind === 'text' && k.text === key),
        key,
      ).toBe(true);
    }
    for (const name of ['Tabulador', 'Deshacer', 'Rehacer', 'Buscar', 'Llave que abre']) {
      expect(bar.querySelector(`[aria-label="${name}"]`), name).not.toBeNull();
    }
    // No two keys with the same name.
    expect(new Set(SYMBOL_KEYS.map((k) => k.name)).size).toBe(SYMBOL_KEYS.length);
  });

  it('writes the symbol where the cursor is, one by one', () => {
    const { last } = open();
    press('Llave que abre');
    press('Paréntesis que abre');
    press('Flecha');
    expect(last()).toBe('{(=>');
  });

  it('replaces what is selected, as typing does', () => {
    const { last, container } = open('abc');
    const content = container.querySelector('.cm-content') as HTMLElement;
    fireEvent.keyDown(content, { key: 'a', ctrlKey: true });
    press('Llave que abre');
    expect(last()).toBe('{');
  });

  it('Tab indents, and undo and redo walk the history', () => {
    const { last } = open();
    press('Tabulador');
    expect(last()).toMatch(/^\s+$/);
    press('Deshacer');
    expect(last()).toBe('');
    press('Rehacer');
    expect(last()).toMatch(/^\s+$/);
  });

  it('pressing a key does not take the focus from the editor', () => {
    open();
    const key = screen.getByRole('button', { name: 'Llave que abre' });
    // A mouse or pointer press is cancelled, so the keyboard stays open.
    expect(fireEvent.mouseDown(key)).toBe(false);
    expect(fireEvent.pointerDown(key)).toBe(false);
  });

  it('Buscar opens the search panel', () => {
    const { container } = open('hola');
    expect(container.querySelector('.cm-search')).toBeNull();
    press('Buscar');
    expect(container.querySelector('.cm-search')).not.toBeNull();
  });
});
