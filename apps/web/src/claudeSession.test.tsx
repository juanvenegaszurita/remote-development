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
import type { ClaudeLoginState, ClaudeSession, CurrentUser } from '@devpod/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClaudeSessionPage } from './components/ClaudeSessionPage.js';
import { TokenBanner } from './components/TokenBanner.js';
import { useProjects } from './hooks/useProjects.js';
import { parseRoute, routeHash } from './route.js';

const admin: CurrentUser = { id: 'u1', email: 'a@b.c', name: 'Ana', role: 'admin' };
const member: CurrentUser = { ...admin, id: 'u2', role: 'member' };
const URL_ = 'https://claude.ai/oauth/authorize?Il_AVu-qwgWLs4UUyn3GL2pIxPajc9PDo4koikKwrCszo';

const session = (
  login: ClaudeLoginState,
  token: ClaudeSession['token'] = { source: 'environment', expiresAt: '2027-03-01' },
): ClaudeSession => ({ token, login });

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

/** A server that answers each request in turn; the requests are kept to be read. */
function server(answers: Record<string, () => Promise<Response>>) {
  const calls: { key: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${url}`;
      calls.push({
        key,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
      });
      const answer = answers[key];
      return answer ? answer() : Promise.resolve(new Response('not found', { status: 404 }));
    }),
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('route', () => {
  it('reads and writes #/claude', () => {
    // The old address still opens it, as a section of the settings (F40).
    expect(parseRoute('#/claude')).toEqual({ name: 'settings', section: 'claude' });
    expect(parseRoute('#/settings/claude')).toEqual({ name: 'settings', section: 'claude' });
    expect(routeHash({ name: 'settings', section: 'claude' })).toBe('#/settings/claude');
  });
});

describe('ClaudeSessionPage (F19)', () => {
  it('is only for admins and asks the server for nothing otherwise', () => {
    const calls = server({});
    render(<ClaudeSessionPage user={member} />);
    expect(screen.getByText(/Solo un admin/)).toBeTruthy();
    expect(calls).toEqual([]);
  });

  it('shows where the session comes from and starts the sign-in', async () => {
    const calls = server({
      'GET /api/claude/session': () => json(session({ status: 'idle' })),
      'POST /api/claude/login': () => json(session({ status: 'starting' }), 202),
    });
    render(<ClaudeSessionPage user={admin} />);
    expect(await screen.findByText('Sesión activa')).toBeTruthy();
    expect(screen.getByText(/variable CLAUDE_CODE_OAUTH_TOKEN/)).toBeTruthy();
    expect(screen.getByText(/Vence el/)).toBeTruthy();
    // There is nothing saved to forget yet.
    expect(screen.queryByText('Olvidar la sesión guardada')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Iniciar sesión con Claude' }));
    expect(await screen.findByText('Preparando el inicio de sesión…')).toBeTruthy();
    expect(calls.map((c) => c.key)).toContain('POST /api/claude/login');
  });

  it('opens the link, sends only a well-formed code, and reports the result', async () => {
    const calls = server({
      'GET /api/claude/session': () => json(session({ status: 'awaiting_code', url: URL_ })),
      'POST /api/claude/login/code': () => json(session({ status: 'verifying' })),
    });
    render(<ClaudeSessionPage user={admin} />);
    const link = (await screen.findByRole('link', { name: /Abrir Claude/ })) as HTMLAnchorElement;
    expect(link.href).toBe(URL_);
    expect(link.target).toBe('_blank');
    expect(link.rel).toContain('noopener');

    const send = screen.getByRole('button', { name: 'Enviar código' }) as HTMLButtonElement;
    const input = screen.getByLabelText(/Pega aquí el código/);
    expect(send.disabled).toBe(true);
    fireEvent.change(input, { target: { value: 'two words' } });
    expect(screen.getByText('Ese código no parece completo.')).toBeTruthy();
    expect(send.disabled).toBe(true);

    fireEvent.change(input, { target: { value: '  good-code#state123  ' } });
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    expect(await screen.findByText('Verificando el código con Claude…')).toBeTruthy();
    // The object goes as the body, trimmed: the server reads it as JSON, not as a string.
    expect(calls.find((c) => c.key === 'POST /api/claude/login/code')?.body).toEqual({
      code: 'good-code#state123',
    });
  });

  it('follows the server while the sign-in runs, and shows a failure with a way to retry', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const states: ClaudeSession[] = [
      session({ status: 'verifying' }),
      session({ status: 'failed', error: 'Claude no aceptó el código.' }),
    ];
    server({
      'GET /api/claude/session': () =>
        json(states.shift() ?? states[0] ?? session({ status: 'idle' })),
    });
    render(<ClaudeSessionPage user={admin} />);
    expect(await screen.findByText('Verificando el código con Claude…')).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1600);
    });
    expect((await screen.findByRole('alert')).textContent).toContain('Claude no aceptó el código.');
    expect(screen.getByRole('button', { name: 'Iniciar sesión con Claude' })).toBeTruthy();
  });

  it('offers to forget a saved session, after asking', async () => {
    const calls = server({
      'GET /api/claude/session': () =>
        json(session({ status: 'idle' }, { source: 'login', expiresAt: '2027-12-18' })),
      'DELETE /api/claude/token': () =>
        json(session({ status: 'idle' }, { source: 'none', expiresAt: null })),
    });
    render(<ClaudeSessionPage user={admin} />);
    expect(await screen.findByText(/Iniciaste sesión desde la app/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Olvidar la sesión guardada' }));
    fireEvent.click(screen.getByRole('button', { name: 'Olvidar' }));
    expect(await screen.findByText('Sin sesión')).toBeTruthy();
    expect(calls.map((c) => c.key)).toContain('DELETE /api/claude/token');
  });

  it('shows the server error of an action', async () => {
    server({
      'GET /api/claude/session': () => json(session({ status: 'idle' })),
      'POST /api/claude/login': () =>
        json({ error: 'login_in_progress', message: 'Ya hay un inicio de sesión en curso.' }, 409),
    });
    render(<ClaudeSessionPage user={admin} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Iniciar sesión con Claude' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Ya hay un inicio de sesión');
  });
});

describe('TokenBanner renewal', () => {
  const status = {
    claudeToken: { expiresAt: '2026-12-20', daysLeft: 2, source: 'login' as const },
    claudeUsage: null,
  };

  it('gives admins a way to sign in again', () => {
    const onRenew = vi.fn();
    render(<TokenBanner status={status} onRenew={onRenew} />);
    fireEvent.click(screen.getByRole('button', { name: 'Iniciar sesión' }));
    expect(onRenew).toHaveBeenCalled();
  });

  it('has no button for anyone else', () => {
    render(<TokenBanner status={status} />);
    expect(screen.queryByRole('button', { name: 'Iniciar sesión' })).toBeNull();
  });
});

describe('deleting a project', () => {
  it('sends the confirmation as a JSON object, not as a string of JSON', async () => {
    const calls = server({
      'GET /api/projects': () => json([]),
      'POST /api/projects/p1/purge': () => Promise.resolve(new Response(null, { status: 204 })),
    });
    const { result } = renderHook(() => useProjects());
    await waitFor(() => expect(result.current.state.status).toBe('ready'));
    await act(async () => {
      await result.current.purge('p1', 'Tienda');
    });
    expect(calls.find((c) => c.key === 'POST /api/projects/p1/purge')?.body).toEqual({
      confirm: 'Tienda',
    });
  });
});
