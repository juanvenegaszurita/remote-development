// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { CurrentUser, UserDto } from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initials, UsersOrNothing } from './components/UsersPage.js';
import { LoginPage } from './pages/LoginPage.js';
import { parseRoute, routeHash } from './route.js';

const me: CurrentUser = { id: 'u1', email: 'jefa@example.com', name: 'Jefa Uno', role: 'admin' };
const jefa: UserDto = {
  ...me,
  email: 'jefa@example.com',
  fromEnv: true,
  createdAt: '',
  lastLoginAt: '2026-12-01T00:00:00Z',
};
const ana: UserDto = {
  id: 'u2',
  email: 'ana@example.com',
  name: '',
  role: 'member',
  fromEnv: false,
  createdAt: '',
  lastLoginAt: null,
};

let list: UserDto[];
let calls: { url: string; method: string; body: unknown }[];

beforeEach(() => {
  list = [jefa, ana];
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      calls.push({ url, method, body });
      const json = (value: unknown, status = 200) =>
        Promise.resolve(new Response(JSON.stringify(value), { status }));
      if (url === '/api/users' && method === 'GET') return json(list);
      if (url === '/api/users' && method === 'POST') {
        if (body['email'] === 'ana@example.com') {
          return json({ error: 'user_exists', message: 'Ese correo ya tiene acceso.' }, 409);
        }
        const added = { ...ana, id: 'u3', email: String(body['email']), role: body['role'] };
        list = [...list, added as UserDto];
        return json(added, 201);
      }
      if (url === '/api/users/u2' && method === 'PATCH') {
        list = [jefa, { ...ana, role: body['role'] as UserDto['role'] }];
        return json(list[1]);
      }
      if (url === '/api/users/u2' && method === 'DELETE') {
        list = [jefa];
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      return json({}, 404);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('LoginPage', () => {
  it('offers Google and the password when both are on', () => {
    render(<LoginPage modes={['password', 'google']} onLogin={() => Promise.resolve()} />);
    const google = screen.getByRole('link', { name: /Entrar con Google/ });
    expect(google.getAttribute('href')).toBe('/api/auth/google');
    expect(screen.getByLabelText('Contraseña')).toBeTruthy();
    expect(screen.getByText('o con la contraseña')).toBeTruthy();
  });

  it('only Google: no password form and no Cloudflare note', () => {
    render(<LoginPage modes={['google']} onLogin={() => Promise.resolve()} />);
    expect(screen.getByRole('link', { name: /Entrar con Google/ })).toBeTruthy();
    expect(screen.queryByLabelText('Contraseña')).toBeNull();
    expect(screen.queryByText(/Cloudflare/)).toBeNull();
  });

  it('shows why a Google login came back, once, and cleans the address', () => {
    window.history.replaceState(null, '', '/?login_error=not_invited#/');
    render(<LoginPage modes={['google']} onLogin={() => Promise.resolve()} />);
    expect(screen.getByRole('alert').textContent).toMatch(/no tiene acceso/);
    expect(window.location.search).toBe('');
    expect(window.location.hash).toBe('#/');
  });
});

describe('UsersPage', () => {
  it('lists people; the env admin and yourself cannot be changed', async () => {
    render(<UsersOrNothing user={me} />);
    const rows = await screen.findAllByRole('listitem');
    expect(rows).toHaveLength(2);
    const [first, second] = rows;
    if (!first || !second) throw new Error('rows');
    expect(within(first).getByText('(tú)')).toBeTruthy();
    expect(within(first).getByText(/por ADMIN_EMAILS/)).toBeTruthy();
    expect(within(first).getByRole<HTMLSelectElement>('combobox').disabled).toBe(true);
    expect(within(first).queryByRole('button', { name: 'Quitar' })).toBeNull();
    expect(within(second).getByText(/Todavía no entra/)).toBeTruthy();
  });

  it('invites by email and shows the server error', async () => {
    render(<UsersOrNothing user={me} />);
    await screen.findAllByRole('listitem');
    const email = screen.getByLabelText('Invitar por correo de Google');
    fireEvent.change(email, { target: { value: 'ana@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Ese correo ya tiene acceso.');

    fireEvent.change(email, { target: { value: 'bea@example.com' } });
    fireEvent.change(screen.getByLabelText('Rol'), { target: { value: 'admin' } });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar' }));
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(3));
    expect(calls.find((c) => c.method === 'POST' && c.body !== null)?.body).toEqual({
      email: 'ana@example.com',
      role: 'member',
    });
    expect(calls.filter((c) => c.method === 'POST').at(-1)?.body).toEqual({
      email: 'bea@example.com',
      role: 'admin',
    });
  });

  it('changes a role and removes a person after confirming', async () => {
    render(<UsersOrNothing user={me} />);
    fireEvent.change(await screen.findByLabelText('Rol de ana@example.com'), {
      target: { value: 'admin' },
    });
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLSelectElement>('Rol de ana@example.com').value).toBe(
        'admin',
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Quitar' }));
    const dialog = screen.getByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Quitar' }));
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1));
  });

  it('is only for admins', () => {
    render(<UsersOrNothing user={{ ...me, role: 'member' }} />);
    expect(screen.getByText(/Solo un administrador/)).toBeTruthy();
    expect(calls).toHaveLength(0);
  });
});

describe('helpers', () => {
  it('makes initials from the name or the email', () => {
    expect(initials({ name: 'Ana Pérez', email: null })).toBe('AP');
    expect(initials({ name: '', email: 'juan.carlos@example.com' })).toBe('JC');
    expect(initials({ name: '', email: 'bea@example.com' })).toBe('BE');
  });

  it('routes #/users', () => {
    expect(parseRoute('#/users')).toEqual({ name: 'users' });
    expect(routeHash({ name: 'users' })).toBe('#/users');
  });
});
