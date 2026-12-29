// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { PublishRecord } from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PublishHistory } from './components/PublishHistory.js';

const record = (id: string, commit: string, extra: Partial<PublishRecord> = {}): PublishRecord => ({
  id,
  branch: 'preview',
  commit,
  message: `feat: ${id}`,
  status: 'pushed',
  error: null,
  deployStatus: 'running',
  createdAt: '2026-01-01T10:00:00.000Z',
  repo: 'main',
  repoPath: '',
  ...extra,
});

let history: PublishRecord[];
let posts: string[];
/** What the next rollback answers, if not a success. */
let failure: { status: number; error: string; message: string } | null;

beforeEach(() => {
  posts = [];
  failure = null;
  history = [
    record('nueva', 'c'.repeat(40)),
    record('mala', '', { status: 'failed', commit: null, deployStatus: null }),
    record('media', 'b'.repeat(40), { canRollback: true }),
    record('vieja', 'a'.repeat(40), { canRollback: true }),
  ];
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push(url);
      if (failure) {
        const { status, ...rest } = failure;
        return Promise.resolve(Response.json(rest, { status }));
      }
      const id = url.split('/').at(-2) ?? '';
      const found = history.find((p) => p.id === id);
      return Promise.resolve(
        Response.json({
          repo: 'main',
          commit: found?.commit ?? '',
          mode: id === 'nueva' ? 'latest' : 'rollback',
        }),
      );
    }
    return Promise.resolve(Response.json(history));
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const row = async (name: RegExp) => (await screen.findByText(name)).closest('li') as HTMLElement;

describe('rollback from the publish list (F30)', () => {
  it('only the publishes that can be deployed again have the button', async () => {
    render(<PublishHistory projectId="p1" />);
    expect(
      within(await row(/feat: vieja/)).getByRole('button', { name: 'Desplegar esta versión' }),
    ).toBeTruthy();
    expect(
      within(await row(/feat: media/)).getByRole('button', { name: 'Desplegar esta versión' }),
    ).toBeTruthy();
    // The newest is what is deployed; a failed push has nothing to deploy.
    expect(within(await row(/feat: nueva/)).queryByRole('button')).toBeNull();
    expect(within(await row(/feat: mala/)).queryByRole('button')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Desplegar esta versión' })).toHaveLength(2);
  });

  it('asks first, saying it is only in Coolify, and sends nothing until confirmed', async () => {
    render(<PublishHistory projectId="p1" />);
    fireEvent.click(
      within(await row(/feat: vieja/)).getByRole('button', { name: 'Desplegar esta versión' }),
    );
    const ask = screen.getByRole('alertdialog');
    expect(within(ask).getByText('aaaaaaa')).toBeTruthy();
    expect(within(ask).getByText(/tu código y Git no cambian/)).toBeTruthy();
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(posts).toEqual([]);
  });

  it('deploys the chosen version and says Coolify is on it', async () => {
    render(<PublishHistory projectId="p1" />);
    fireEvent.click(
      within(await row(/feat: media/)).getByRole('button', { name: 'Desplegar esta versión' }),
    );
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Desplegar' }),
    );
    expect(await screen.findByText('Coolify está desplegando la versión bbbbbbb.')).toBeTruthy();
    expect(posts).toEqual(['/api/projects/p1/publishes/media/rollback']);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('marks the version Coolify serves, warns it is a rollback, and offers the way back', async () => {
    history = [
      record('nueva', 'c'.repeat(40), { canRollback: true }),
      record('media', 'b'.repeat(40), { canRollback: true, rolledBack: true }),
      record('vieja', 'a'.repeat(40), { canRollback: true }),
    ];
    render(<PublishHistory projectId="p1" />);
    expect(await screen.findByText(/Coolify está sirviendo una versión anterior/)).toBeTruthy();
    expect(
      within(await row(/feat: media/)).getByText(/Es la versión que Coolify sirve ahora/),
    ).toBeTruthy();
    // The newest says what the button really does.
    const back = within(await row(/feat: nueva/)).getByRole('button', {
      name: 'Volver a la más nueva',
    });
    fireEvent.click(back);
    expect(
      within(screen.getByRole('alertdialog')).getByText('¿Volver a la versión más nueva?'),
    ).toBeTruthy();
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Desplegar' }),
    );
    expect(
      await screen.findByText(/Coolify vuelve a construir la versión más nueva \(ccccccc\)/),
    ).toBeTruthy();
  });

  it('without a Coolify connection that can write, it says what to do and keeps the question open', async () => {
    failure = {
      status: 409,
      error: 'no_connection',
      message:
        'Primero conecta Coolify con un token de escritura (un admin lo hace en Configuración → Coolify).',
    };
    render(<PublishHistory projectId="p1" />);
    fireEvent.click(
      within(await row(/feat: vieja/)).getByRole('button', { name: 'Desplegar esta versión' }),
    );
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Desplegar' }),
    );
    expect(
      await screen.findByText(/Primero conecta Coolify con un token de escritura/),
    ).toBeTruthy();
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    expect(screen.queryByText(/Coolify está desplegando/)).toBeNull();
    // It can be tried again once fixed.
    failure = null;
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Desplegar' }),
    );
    await waitFor(() => expect(posts).toHaveLength(2));
  });

  it('shows what Coolify refused', async () => {
    failure = {
      status: 502,
      error: 'coolify_error',
      message: 'Coolify respondió 422: git_commit_sha: no válido',
    };
    render(<PublishHistory projectId="p1" />);
    fireEvent.click(
      within(await row(/feat: vieja/)).getByRole('button', { name: 'Desplegar esta versión' }),
    );
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Desplegar' }),
    );
    expect(await screen.findByText(/git_commit_sha: no válido/)).toBeTruthy();
  });
});
