// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AI_CONTEXT_MAX } from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectContext } from './components/ProjectContext.js';

let saved: { text: string; updatedAt: string | null };
let calls: Array<{ method: string; path: string; body?: Record<string, unknown> }>;
let failure: { status: number; error: string; message: string } | null;
let draft: string;
let proposalGate: Promise<void> | null;

beforeEach(() => {
  saved = { text: 'Es una tienda.', updatedAt: '2026-02-03T04:05:06.000Z' };
  calls = [];
  failure = null;
  draft = '## Qué es\nUna tienda en línea.';
  proposalGate = null;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body
      ? (JSON.parse(String(init.body)) as Record<string, unknown>)
      : undefined;
    calls.push({ method, path: url, ...(body ? { body } : {}) });
    if (proposalGate && url.endsWith('/proposal')) await proposalGate;
    if (failure && method !== 'GET') {
      const { status, ...rest } = failure;
      return Response.json(rest, { status });
    }
    if (url.endsWith('/proposal')) return Response.json({ text: draft });
    if (method === 'PUT') {
      saved = { text: String(body?.['text']).trimEnd(), updatedAt: '2026-02-04T00:00:00.000Z' };
      return Response.json(saved);
    }
    return Response.json(saved);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const box = () => screen.getByLabelText('Contexto del proyecto') as HTMLTextAreaElement;
const open = async () => {
  render(<ProjectContext projectId="p1" />);
  await waitFor(() => expect(box().value).toBe(saved.text));
};
const type = (value: string) => fireEvent.change(box(), { target: { value } });

describe('the context of the project in its settings (F39)', () => {
  it('shows what is saved, and says what it is for', async () => {
    await open();
    expect(screen.getByText('Contexto para la IA')).toBeTruthy();
    expect(screen.getByText(/todas/)).toBeTruthy();
    expect(screen.getByLabelText('Tamaño del contexto').textContent).toBe(
      `14 / ${AI_CONTEXT_MAX.toLocaleString('es')}`,
    );
    expect(calls).toEqual([{ method: 'GET', path: '/api/projects/p1/context' }]);
  });

  it('cannot be saved until it changes, and warns that there is something unsaved', async () => {
    await open();
    const button = screen.getByRole('button', { name: 'Guardar contexto' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.queryByText('Hay cambios sin guardar.')).toBeNull();
    type('Es una tienda. Usa pnpm.');
    expect(button.disabled).toBe(false);
    expect(screen.getByText('Hay cambios sin guardar.')).toBeTruthy();
  });

  it('saves, and says it applies from the next message of any conversation', async () => {
    await open();
    type('Es una tienda. Usa pnpm.');
    fireEvent.click(screen.getByRole('button', { name: 'Guardar contexto' }));
    expect(
      await screen.findByText(/Vale desde el próximo mensaje de cualquier conversación/),
    ).toBeTruthy();
    expect(calls.at(-1)).toEqual({
      method: 'PUT',
      path: '/api/projects/p1/context',
      body: { text: 'Es una tienda. Usa pnpm.' },
    });
    expect(
      (screen.getByRole('button', { name: 'Guardar contexto' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('emptying it removes the context', async () => {
    await open();
    type('');
    fireEvent.click(screen.getByRole('button', { name: 'Guardar contexto' }));
    expect(await screen.findByText('Contexto quitado.')).toBeTruthy();
    expect(calls.at(-1)?.body).toEqual({ text: '' });
  });

  it('over the limit it cannot be saved, and the counter says so', async () => {
    await open();
    type('x'.repeat(AI_CONTEXT_MAX + 1));
    expect(
      (screen.getByRole('button', { name: 'Guardar contexto' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getByLabelText('Tamaño del contexto').className).toContain('text-red-300');
    type('x'.repeat(AI_CONTEXT_MAX));
    expect(
      (screen.getByRole('button', { name: 'Guardar contexto' }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it('shows what the server refuses and keeps what was written', async () => {
    await open();
    type('cambio');
    failure = {
      status: 400,
      error: 'too_long',
      message: 'El contexto puede tener hasta 20.000 caracteres.',
    };
    fireEvent.click(screen.getByRole('button', { name: 'Guardar contexto' }));
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'El contexto puede tener hasta 20.000 caracteres.',
    );
    expect(box().value).toBe('cambio');
  });

  it('a context that cannot be read says so, and there is nothing to edit', async () => {
    vi.stubGlobal('fetch', async () =>
      Response.json(
        { error: 'project_not_found', message: 'No existe ese proyecto.' },
        { status: 404 },
      ),
    );
    render(<ProjectContext projectId="p1" />);
    expect(await screen.findByText('No existe ese proyecto.')).toBeTruthy();
    expect(box().disabled).toBe(true);
  });
});

describe('a draft by Claude (F39)', () => {
  it('on an empty box it generates at once, and does not save', async () => {
    saved = { text: '', updatedAt: null };
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Generar con IA' }));
    await waitFor(() => expect(box().value).toBe(draft));
    expect(screen.getByText(/Borrador de Claude/)).toBeTruthy();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
    // To keep it, it has to be saved.
    expect(
      (screen.getByRole('button', { name: 'Guardar contexto' }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it('with something written it asks before replacing it, and keeps it if cancelled', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Generar con IA' }));
    const ask = screen.getByRole('alertdialog');
    expect(within(ask).getByText('¿Reemplazar lo que escribiste?')).toBeTruthy();
    expect(calls.some((c) => c.path.endsWith('/proposal'))).toBe(false);
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancelar' }));
    expect(box().value).toBe('Es una tienda.');

    fireEvent.click(screen.getByRole('button', { name: 'Generar con IA' }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Generar borrador' }),
    );
    await waitFor(() => expect(box().value).toBe(draft));
    // What was saved is still what was saved.
    expect(saved.text).toBe('Es una tienda.');
  });

  it('shows that it is reading, and blocks the box while it does', async () => {
    saved = { text: '', updatedAt: null };
    let open_!: () => void;
    proposalGate = new Promise<void>((resolve) => (open_ = resolve));
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Generar con IA' }));
    expect(await screen.findByRole('button', { name: 'Leyendo el proyecto…' })).toBeTruthy();
    expect(box().disabled).toBe(true);
    open_();
    await waitFor(() => expect(box().value).toBe(draft));
    expect(box().disabled).toBe(false);
  });

  it('if Claude cannot, it says so and leaves the box as it was', async () => {
    saved = { text: '', updatedAt: null };
    await open();
    failure = {
      status: 502,
      error: 'proposal_failed',
      message: 'Claude no pudo proponer el contexto.',
    };
    fireEvent.click(screen.getByRole('button', { name: 'Generar con IA' }));
    expect(await screen.findByText('Claude no pudo proponer el contexto.')).toBeTruthy();
    expect(box().value).toBe('');
  });
});
