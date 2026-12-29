// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { CurrentUser, UserDto } from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initials, UsersOrNothing } from './components/UsersPage.js';
import { LoginPage } from './pages/LoginPage.js';
import { ApiError } from './api.js';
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
      if (url === '/api/auth/email/code')
        return Promise.resolve(new Response(null, { status: 204 }));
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
  const noop = () => Promise.resolve();

  it('asks the email, then the code, and logs in with both', async () => {
    const onCodeLogin = vi.fn(() => Promise.resolve());
    render(<LoginPage modes={['email']} onLogin={noop} onCodeLogin={onCodeLogin} />);
    expect(screen.queryByLabelText('Contraseña')).toBeNull();
    fireEvent.change(screen.getByLabelText('Correo'), { target: { value: 'ana@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviarme un código' }));
    const code = await screen.findByLabelText('Código');
    expect(calls.at(-1)).toEqual({
      url: '/api/auth/email/code',
      method: 'POST',
      body: { email: 'ana@example.com' },
    });
    expect(screen.getByText(/le llegó un código de 6 dígitos/)).toBeTruthy();
    const enter = screen.getByRole<HTMLButtonElement>('button', { name: 'Entrar con el código' });
    fireEvent.change(code, { target: { value: '12 34-5' } });
    expect(enter.disabled).toBe(true);
    fireEvent.change(code, { target: { value: '123456' } });
    fireEvent.click(enter);
    await waitFor(() => expect(onCodeLogin).toHaveBeenCalledWith('ana@example.com', '123456'));
  });

  it('shows a wrong code and lets you go back to another email', async () => {
    const onCodeLogin = vi.fn(() =>
      Promise.reject(new ApiError(401, 'invalid_code', 'El código no es válido o ya venció.', {})),
    );
    render(<LoginPage modes={['email']} onLogin={noop} onCodeLogin={onCodeLogin} />);
    fireEvent.change(screen.getByLabelText('Correo'), { target: { value: 'ana@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviarme un código' }));
    fireEvent.change(await screen.findByLabelText('Código'), { target: { value: '000000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Entrar con el código' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/no es válido/);
    fireEvent.click(screen.getByRole('button', { name: 'Reenviar código' }));
    expect(await screen.findByText(/te llega un código nuevo/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Usar otro correo' }));
    expect(screen.getByLabelText('Correo')).toBeTruthy();
  });

  it('offers the code and the password when both are on', () => {
    render(<LoginPage modes={['password', 'email']} onLogin={noop} onCodeLogin={noop} />);
    expect(screen.getByLabelText('Correo')).toBeTruthy();
    expect(screen.getByLabelText('Contraseña')).toBeTruthy();
    expect(screen.getByText('o con la contraseña')).toBeTruthy();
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
    const email = screen.getByLabelText('Invitar por correo');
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
    // The old address still opens it, as a section of the settings (F40).
    expect(parseRoute('#/users')).toEqual({ name: 'settings', section: 'users' });
    expect(parseRoute('#/settings/users')).toEqual({ name: 'settings', section: 'users' });
    expect(routeHash({ name: 'settings', section: 'users' })).toBe('#/settings/users');
  });
});
