// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import type { CurrentUser, ProviderStatus, SessionDto } from '@devpod/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConversationPicker } from './components/ConversationPicker.js';
import { CursorPage } from './components/CursorPage.js';
import { useProjectSession } from './hooks/useProjectSession.js';
import { parseRoute, routeHash } from './route.js';

const admin: CurrentUser = { id: 'u1', email: 'a@b.c', name: 'Ana', role: 'admin' };
const member: CurrentUser = { ...admin, id: 'u2', role: 'member' };

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

function server(answers: Record<string, () => Promise<Response>>) {
  const calls: { key: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${url}`;
      calls.push({ key, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
      const answer = answers[key];
      return answer ? answer() : Promise.resolve(new Response('not found', { status: 404 }));
    }),
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('route', () => {
  it('reads and writes #/cursor', () => {
    expect(parseRoute('#/cursor')).toEqual({ name: 'cursor' });
    expect(routeHash({ name: 'cursor' })).toBe('#/cursor');
  });
});

describe('CursorPage (F22)', () => {
  it('is only for admins and asks the server for nothing otherwise', () => {
    const calls = server({});
    render(<CursorPage user={member} />);
    expect(screen.getByText(/Solo un admin/)).toBeTruthy();
    expect(calls).toEqual([]);
  });

  it('warns when the program is not in the pod', async () => {
    server({
      'GET /api/cursor/session': () => json({ installed: false, key: { source: 'none' } }),
    });
    render(<CursorPage user={admin} />);
    expect(await screen.findByText('Sin API key')).toBeTruthy();
    expect(screen.getByText(/no está\s+instalado en el pod/)).toBeTruthy();
    expect(screen.getByText(/INSTALL_CURSOR=1/)).toBeTruthy();
  });

  it('saves the key as an object, shows what the CLI said, and never shows the key', async () => {
    const calls = server({
      'GET /api/cursor/session': () => json({ installed: true, key: { source: 'none' } }),
      'PUT /api/cursor/key': () =>
        json({ session: { installed: true, key: { source: 'saved' } }, check: 'ok' }),
    });
    render(<CursorPage user={admin} />);
    await screen.findByText('Sin API key');
    const box = screen.getByLabelText('API key de Cursor') as HTMLInputElement;
    expect(box.type).toBe('password');
    fireEvent.change(box, { target: { value: '  key_abc123456789  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar y probar' }));

    expect((await screen.findByRole('status')).textContent).toBe('Cursor la aceptó.');
    expect(calls.find((c) => c.key === 'PUT /api/cursor/key')?.body).toEqual({
      key: 'key_abc123456789',
    });
    expect(box.value).toBe('');
    expect(screen.getByText(/Guardada desde la app/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Olvidar la key guardada' })).toBeTruthy();
  });

  it('says so when the CLI does not confirm the key, but it stays saved', async () => {
    server({
      'GET /api/cursor/session': () => json({ installed: true, key: { source: 'none' } }),
      'PUT /api/cursor/key': () =>
        json({ session: { installed: true, key: { source: 'saved' } }, check: 'failed' }),
    });
    render(<CursorPage user={admin} />);
    await screen.findByText('Sin API key');
    fireEvent.change(screen.getByLabelText('API key de Cursor'), {
      target: { value: 'key_abc123456789' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar y probar' }));
    expect((await screen.findByRole('status')).textContent).toContain('no confirmó');
    expect(screen.getByText(/Guardada desde la app/)).toBeTruthy();
  });

  it('shows a field error from the server next to the key', async () => {
    server({
      'GET /api/cursor/session': () => json({ installed: true, key: { source: 'none' } }),
      'PUT /api/cursor/key': () =>
        json({ error: 'invalid_key', message: 'La API key no lleva espacios.', field: 'key' }, 400),
    });
    render(<CursorPage user={admin} />);
    await screen.findByText('Sin API key');
    fireEvent.change(screen.getByLabelText('API key de Cursor'), { target: { value: 'una key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar y probar' }));
    expect(await screen.findByText('La API key no lleva espacios.')).toBeTruthy();
  });

  it('forgets the saved key after asking', async () => {
    const calls = server({
      'GET /api/cursor/session': () => json({ installed: true, key: { source: 'saved' } }),
      'DELETE /api/cursor/key': () => json({ installed: true, key: { source: 'none' } }),
    });
    render(<CursorPage user={admin} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Olvidar la key guardada' }));
    fireEvent.click(screen.getByRole('button', { name: 'Olvidar' }));
    expect(await screen.findByText('Sin API key')).toBeTruthy();
    expect(calls.map((c) => c.key)).toContain('DELETE /api/cursor/key');
  });
});

describe('starting a conversation on another provider', () => {
  const session = (id: string, provider: SessionDto['provider'], title: string): SessionDto => ({
    id,
    projectId: 'p1',
    title,
    status: 'idle',
    provider,
    claudeSessionId: null,
    createdAt: new Date().toISOString(),
    lastTurnAt: null,
  });
  const providers = (cursor: Partial<ProviderStatus> = {}): ProviderStatus[] => [
    { id: 'claude', label: 'Claude', installed: true, configured: true },
    { id: 'cursor', label: 'Cursor', installed: true, configured: true, ...cursor },
  ];
  const open = (list: ProviderStatus[] | undefined, onCreate = vi.fn(async () => undefined)) => {
    render(
      <ConversationPicker
        sessions={[session('s1', 'claude', 'Una'), session('s2', 'cursor', 'Dos')]}
        currentId="s2"
        currentEmpty={false}
        providers={list}
        onSelect={() => undefined}
        onCreate={onCreate}
        onRename={async () => undefined}
        onRemove={async () => undefined}
        onOpen={() => undefined}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Conversaciones \(actual: Dos\)/ }));
    return onCreate;
  };

  it('offers Cursor next to Claude when it is installed and has its key', async () => {
    const onCreate = open(providers());
    fireEvent.click(screen.getByRole('button', { name: 'Nueva conversación con Cursor' }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith('cursor'));
  });

  it("the usual button is still Claude's, with no provider named", async () => {
    const onCreate = open(providers());
    fireEvent.click(screen.getByRole('button', { name: 'Nueva conversación' }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith(undefined));
  });

  it('does not offer a provider that cannot run, and shows nothing new without providers', () => {
    for (const list of [
      providers({ configured: false }),
      providers({ installed: false }),
      undefined,
    ]) {
      cleanup();
      open(list);
      expect(screen.queryByRole('button', { name: /con Cursor/ })).toBeNull();
      expect(screen.getByRole('button', { name: 'Nueva conversación' })).toBeTruthy();
    }
  });

  it('tags the conversations that run on Cursor, and only those', () => {
    open(providers());
    const dialog = screen.getByRole('dialog', { name: 'Conversaciones del proyecto' });
    const tags = dialog.querySelectorAll('[title="Esta conversación corre en Cursor"]');
    expect(tags).toHaveLength(1);
    // The one shown in the bar is tagged too; Claude's are not.
    expect(screen.getAllByTitle('Esta conversación corre en Cursor').length).toBeGreaterThanOrEqual(
      2,
    );
    expect(screen.queryByTitle('Esta conversación corre en Claude')).toBeNull();
  });
});

describe('the conversation hook', () => {
  const created = {
    id: 's9',
    projectId: 'p1',
    title: null,
    status: 'idle',
    provider: 'cursor',
    claudeSessionId: null,
    createdAt: '',
    lastTurnAt: null,
  };

  it('names the provider in the request only when it is not Claude', async () => {
    const calls = server({
      'GET /api/projects/p1/sessions': () => json([]),
      'POST /api/projects/p1/sessions': () => json(created, 201),
    });
    const { result } = renderHook(() => useProjectSession('p1', true));
    await waitFor(() => expect(result.current.state.status).toBe('ready'));
    await act(async () => {
      await result.current.create('cursor');
      await result.current.create();
      await result.current.create('claude');
    });
    const posts = calls.filter((c) => c.key.startsWith('POST'));
    expect(posts.map((c) => c.body)).toEqual([{ provider: 'cursor' }, {}, {}]);
  });
});
