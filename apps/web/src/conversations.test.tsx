// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { SOCKET_CLOSE_SESSION_GONE, type ProjectDto, type SessionDto } from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ago } from './components/ConversationPicker.js';
import { ChatPanel } from './components/ChatPanel.js';
import { afterClose } from './hooks/useSession.js';
import { resetOpenSessions } from './projectEvents.js';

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

const session = (
  id: string,
  title: string | null,
  extra: Partial<SessionDto> = {},
): SessionDto => ({
  id,
  projectId: 'p1',
  title,
  status: 'idle',
  provider: 'claude',
  claudeSessionId: null,
  createdAt: new Date().toISOString(),
  lastTurnAt: null,
  ...extra,
});

/** Sockets the chat opened, by session id: the test drives them. */
const sockets: FakeSocket[] = [];

class FakeSocket {
  static OPEN = 1;
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  readonly sessionId: string;
  constructor(url: string) {
    this.sessionId = decodeURIComponent(/sessions\/([^/]+)\/ws/.exec(url)?.[1] ?? '');
    sockets.push(this);
    queueMicrotask(() => {
      this.readyState = 1;
      this.onopen?.();
      const found = list.find((s) => s.id === this.sessionId);
      if (found) {
        this.onmessage?.({
          data: JSON.stringify({
            type: 'snapshot',
            session: found,
            // Used conversations have a message; a new one is empty.
            messages:
              found.title === null
                ? []
                : [
                    {
                      id: 1,
                      sessionId: found.id,
                      turnId: 't',
                      role: 'user',
                      content: { kind: 'text', text: found.title },
                      createdAt: '',
                    },
                  ],
            runningTurnId: null,
          }),
        });
      }
    });
  }
  send() {}
  close() {
    this.readyState = 3;
  }
  serverClose(code: number) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

let list: SessionDto[];
let calls: { url: string; method: string; body: unknown }[];

beforeEach(() => {
  resetOpenSessions();
  sockets.length = 0;
  calls = [];
  list = [session('s1', 'Login con Google'), session('s2', 'Arreglar el carrito')];
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined;
      calls.push({ url, method, body });
      if (url === '/api/projects/p1/sessions' && method === 'GET') {
        return Promise.resolve(new Response(JSON.stringify(list)));
      }
      if (url === '/api/projects/p1/sessions' && method === 'POST') {
        const created = session('s3', null);
        list = [created, ...list];
        return Promise.resolve(new Response(JSON.stringify(created), { status: 201 }));
      }
      const one = /^\/api\/sessions\/([^/]+)$/.exec(url)?.[1];
      if (one && method === 'PATCH') {
        list = list.map((s) =>
          s.id === one ? { ...s, title: (body as { title: string }).title } : s,
        );
        return Promise.resolve(new Response(JSON.stringify(list.find((s) => s.id === one))));
      }
      if (one && method === 'DELETE') {
        if (one === 'busy') {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                error: 'session_busy',
                message: 'Esta conversación tiene un turno en curso.',
              }),
              { status: 409 },
            ),
          );
        }
        list = list.filter((s) => s.id !== one);
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const picker = () => screen.findByRole('button', { name: /^Conversaciones/ });
const openPanel = async () => {
  fireEvent.click(await picker());
  return screen.findByRole('dialog', { name: 'Conversaciones del proyecto' });
};
const lastSocket = () => sockets[sockets.length - 1];

describe('several conversations per project', () => {
  it('shows the latest one and switches to another', async () => {
    render(<ChatPanel project={project} onRemoveFailed={vi.fn()} />);
    expect((await picker()).textContent).toContain('Login con Google');
    const panel = await openPanel();
    expect(within(panel).getAllByRole('listitem')).toHaveLength(2);
    fireEvent.click(within(panel).getByText('Arreglar el carrito'));
    await waitFor(() => expect(lastSocket()?.sessionId).toBe('s2'));
    expect((await picker()).textContent).toContain('Arreglar el carrito');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('starts a new conversation', async () => {
    render(<ChatPanel project={project} onRemoveFailed={vi.fn()} />);
    const panel = await openPanel();
    fireEvent.click(within(panel).getByRole('button', { name: 'Nueva conversación' }));
    await waitFor(() => expect(lastSocket()?.sessionId).toBe('s3'));
    expect(calls.some((c) => c.method === 'POST' && c.url === '/api/projects/p1/sessions')).toBe(
      true,
    );
    await waitFor(async () => expect((await picker()).textContent).toContain('Conversación nueva'));
  });

  it('renames a conversation', async () => {
    render(<ChatPanel project={project} onRemoveFailed={vi.fn()} />);
    const panel = await openPanel();
    fireEvent.click(
      within(panel).getByRole('button', { name: 'Cambiar el nombre de Login con Google' }),
    );
    const input = within(panel).getByRole('textbox', { name: 'Nombre de la conversación' });
    fireEvent.change(input, { target: { value: 'Login OAuth' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Guardar' }));
    expect(await within(panel).findByText('Login OAuth')).toBeTruthy();
    expect(calls).toContainEqual({
      url: '/api/sessions/s1',
      method: 'PATCH',
      body: { title: 'Login OAuth' },
    });
  });

  it('deletes the shown conversation after confirming and opens the next one', async () => {
    render(<ChatPanel project={project} onRemoveFailed={vi.fn()} />);
    const panel = await openPanel();
    fireEvent.click(within(panel).getByRole('button', { name: 'Borrar Login con Google' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('Los cambios que Claude hizo en los archivos se quedan');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Borrar' }));
    await waitFor(() => expect(lastSocket()?.sessionId).toBe('s2'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('says why a busy conversation cannot be deleted', async () => {
    list = [session('busy', 'Trabajando', { status: 'running' }), ...list];
    render(<ChatPanel project={project} onRemoveFailed={vi.fn()} />);
    const panel = await openPanel();
    expect(within(panel).getByText('Trabajando…')).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', { name: 'Borrar Trabajando' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Borrar' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('turno en curso');
  });

  it('moves to another conversation when the shown one is deleted elsewhere', async () => {
    render(<ChatPanel project={project} onRemoveFailed={vi.fn()} />);
    await waitFor(() => expect(lastSocket()?.sessionId).toBe('s1'));
    list = list.filter((s) => s.id !== 's1');
    act(() => lastSocket()?.serverClose(SOCKET_CLOSE_SESSION_GONE));
    await waitFor(() => expect(lastSocket()?.sessionId).toBe('s2'));
  });
});

describe('helpers', () => {
  it('does not reconnect to a deleted conversation', () => {
    expect(afterClose(SOCKET_CLOSE_SESSION_GONE, true)).toBe('session_gone');
  });

  it('says when a conversation was last used', () => {
    const now = Date.parse('2026-12-14T12:00:00Z');
    expect(ago('2026-12-14T11:59:40Z', now)).toBe('ahora');
    expect(ago('2026-12-14T11:55:00Z', now)).toBe('hace 5 min');
    expect(ago('2026-12-14T09:00:00Z', now)).toBe('hace 3 h');
    expect(ago('2026-12-13T09:00:00Z', now)).toBe('ayer');
    expect(ago('2026-12-10T09:00:00Z', now)).toBe('hace 4 días');
  });
});
