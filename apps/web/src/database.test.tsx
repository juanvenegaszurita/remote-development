// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { DatabaseStatus } from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseCard } from './components/DatabaseCard.js';
import { parsePostgresUrl } from './files/postgresUrl.js';

describe('the URL Coolify shows (F32)', () => {
  it('splits it into the fields of the form', () => {
    expect(parsePostgresUrl('postgres://lector:clave@k0abc-postgres:5433/tienda')).toEqual({
      host: 'k0abc-postgres',
      port: 5433,
      database: 'tienda',
      username: 'lector',
      password: 'clave',
    });
    expect(parsePostgresUrl('postgresql://u:p@host/db')).toMatchObject({ port: 5432 });
    // Characters that had to be encoded.
    expect(parsePostgresUrl('postgres://us%40er:p%40ss%2Fw%3Ard@h:5432/mi%20db')).toMatchObject({
      username: 'us@er',
      password: 'p@ss/w:rd',
      database: 'mi db',
    });
  });

  it('anything else is not a URL to read', () => {
    for (const text of [
      '',
      'host',
      'http://a/b',
      'postgres://',
      'postgres://u:p@h:99999/db',
      'x',
    ]) {
      expect(parsePostgresUrl(text), text).toBeNull();
    }
  });
});

const NONE: DatabaseStatus = { configured: false, config: null };
const SOME: DatabaseStatus = {
  configured: true,
  config: {
    host: 'k0abc-postgres',
    port: 5432,
    database: 'tienda',
    username: 'lector',
    ssl: 'disable',
    hasPassword: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
};

let status: DatabaseStatus;
let calls: Array<{ method: string; path: string; body?: Record<string, unknown> }>;
let failure: { status: number; error: string; message: string; field?: string } | null;
let testAnswer: object;

beforeEach(() => {
  status = NONE;
  calls = [];
  failure = null;
  testAnswer = {
    version: 'PostgreSQL 16.2',
    database: 'tienda',
    user: 'lector',
    superuser: false,
    canWrite: false,
  };
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(url, 'http://x');
    const method = init?.method ?? 'GET';
    const body = init?.body
      ? (JSON.parse(String(init.body)) as Record<string, unknown>)
      : undefined;
    calls.push({
      method,
      path: pathname + (searchParams.size ? `?${searchParams}` : ''),
      ...(body ? { body } : {}),
    });
    const json = (value: unknown, code = 200) =>
      Promise.resolve(Response.json(value, { status: code }));
    if (failure && (method !== 'GET' || pathname.endsWith('/tables'))) {
      const { status: code, ...rest } = failure;
      return json(rest, code);
    }
    if (pathname.endsWith('/database') && method === 'GET') return json(status);
    if (pathname.endsWith('/database') && method === 'PUT') {
      status = {
        configured: true,
        config: {
          host: String(body?.['host']),
          port: Number(body?.['port']),
          database: String(body?.['database']),
          username: String(body?.['username']),
          ssl: body?.['ssl'] === 'require' ? 'require' : 'disable',
          hasPassword: body?.['password'] !== undefined || (SOME.config?.hasPassword ?? false),
          updatedAt: '',
        },
      };
      return json(status);
    }
    if (pathname.endsWith('/database') && method === 'DELETE') return json((status = NONE));
    if (pathname.endsWith('/test')) return json(testAnswer);
    if (pathname.endsWith('/tables')) {
      return json({
        tables: [
          { schema: 'public', name: 'clientes', kind: 'table', estimatedRows: 1200, bytes: 16384 },
          { schema: 'ventas', name: 'resumen', kind: 'view', estimatedRows: -1, bytes: 0 },
        ],
        truncated: false,
      });
    }
    if (pathname.endsWith('/table')) {
      const page = Number(searchParams.get('page'));
      return json({
        schema: searchParams.get('schema'),
        name: searchParams.get('name'),
        page,
        pageSize: 100,
        hasMore: page === 0,
        truncated: false,
        durationMs: 3,
        columns: [
          { name: 'id', type: 'integer', nullable: false },
          { name: 'nombre', type: 'text', nullable: true },
        ],
        rows:
          page === 0
            ? [
                ['1', 'Ana'],
                ['2', null],
              ]
            : [['101', 'Luis']],
      });
    }
    if (pathname.endsWith('/query')) {
      return json({
        columns: [{ name: 'total' }],
        rows: [['42']],
        truncated: false,
        durationMs: 7,
      });
    }
    return json({ error: 'not_found', message: 'x' }, 404);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const card = (isAdmin = true) => render(<DatabaseCard projectId="p1" isAdmin={isAdmin} />);

describe('the database card of the project (F32)', () => {
  it('says there is none; only an admin can connect one', async () => {
    const { unmount } = card(true);
    expect(await screen.findByRole('button', { name: 'Conectar base de datos' })).toBeTruthy();
    unmount();
    card(false);
    expect(await screen.findByText(/Un administrador puede conectarla/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Conectar base de datos' })).toBeNull();
  });

  it('a pasted Coolify URL fills the fields and is not kept in the box', async () => {
    card();
    fireEvent.click(await screen.findByRole('button', { name: 'Conectar base de datos' }));
    const paste = screen.getByLabelText(/Pegar la URL de conexión/) as HTMLInputElement;
    fireEvent.change(paste, {
      target: { value: 'postgres://lector:clave@k0abc-postgres:5432/tienda' },
    });
    expect(paste.value).toBe('');
    expect((screen.getByLabelText('Host') as HTMLInputElement).value).toBe('k0abc-postgres');
    expect((screen.getByLabelText('Puerto') as HTMLInputElement).value).toBe('5432');
    expect((screen.getByRole('textbox', { name: 'Base de datos' }) as HTMLInputElement).value).toBe(
      'tienda',
    );
    expect((screen.getByLabelText('Usuario') as HTMLInputElement).value).toBe('lector');
    expect((screen.getByLabelText('Contraseña') as HTMLInputElement).value).toBe('clave');
  });

  it('saves, and the card shows the connection without any password', async () => {
    card();
    fireEvent.click(await screen.findByRole('button', { name: 'Conectar base de datos' }));
    fireEvent.change(screen.getByLabelText(/Pegar la URL/), {
      target: { value: 'postgres://lector:clave@k0abc-postgres:5432/tienda' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByRole('button', { name: 'Explorar' })).toBeTruthy();
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({
      host: 'k0abc-postgres',
      port: 5432,
      database: 'tienda',
      username: 'lector',
      ssl: 'disable',
      password: 'clave',
    });
    expect(screen.getByText(/en k0abc-postgres:5432 · lector/)).toBeTruthy();
    expect(document.body.textContent).not.toContain('clave');
  });

  it('shows what the server refuses and marks the field', async () => {
    card();
    fireEvent.click(await screen.findByRole('button', { name: 'Conectar base de datos' }));
    fireEvent.change(screen.getByLabelText('Host'), { target: { value: 'localhost' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Base de datos' }), {
      target: { value: 'x' },
    });
    fireEvent.change(screen.getByLabelText('Usuario'), { target: { value: 'u' } });
    failure = {
      status: 400,
      error: 'host_blocked',
      message: 'Ese host no se puede usar: es este mismo pod.',
      field: 'host',
    };
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'Ese host no se puede usar: es este mismo pod.',
    );
    expect(screen.queryByRole('button', { name: 'Explorar' })).toBeNull();
  });

  it('editing keeps the saved password unless a new one is typed', async () => {
    status = SOME;
    card();
    fireEvent.click(await screen.findByRole('button', { name: 'Editar conexión' }));
    const password = screen.getByLabelText('Contraseña') as HTMLInputElement;
    expect(password.placeholder).toBe('(sin cambios)');
    fireEvent.change(screen.getByRole('textbox', { name: 'Base de datos' }), {
      target: { value: 'otra' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    expect(calls.find((c) => c.method === 'PUT')?.body).not.toHaveProperty('password');
  });

  it('disconnecting asks first, then forgets the connection', async () => {
    status = SOME;
    card();
    fireEvent.click(await screen.findByRole('button', { name: 'Desconectar' }));
    const ask = screen.getByRole('alertdialog');
    expect(within(ask).getByText(/La base de datos no se toca/)).toBeTruthy();
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancelar' }));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Desconectar' }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Desconectar' }),
    );
    expect(await screen.findByRole('button', { name: 'Conectar base de datos' })).toBeTruthy();
  });

  it('a member can explore but not change the connection', async () => {
    status = SOME;
    card(false);
    expect(await screen.findByRole('button', { name: 'Explorar' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Editar conexión' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Desconectar' })).toBeNull();
  });
});

describe('exploring the database (F32)', () => {
  const explorer = async () => {
    status = SOME;
    card();
    fireEvent.click(await screen.findByRole('button', { name: 'Explorar' }));
    return screen.findByRole('button', { name: /clientes/ });
  };

  it('lists the tables with their kind and size', async () => {
    await explorer();
    expect(screen.getByText(/~1\.?200 filas/)).toBeTruthy();
    expect(screen.getByText(/vista/)).toBeTruthy();
    expect(screen.getByText('ventas.')).toBeTruthy();
  });

  it('opens a table, shows NULL as NULL, and pages', async () => {
    fireEvent.click(await explorer());
    expect(await screen.findByText('Ana')).toBeTruthy();
    expect(screen.getByText('NULL')).toBeTruthy();
    expect(screen.getByText('integer')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Anterior' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(await screen.findByText('Luis')).toBeTruthy();
    expect(calls.at(-1)?.path).toBe(
      '/api/projects/p1/database/table?schema=public&name=clientes&page=1',
    );
    expect((screen.getByRole('button', { name: 'Siguiente' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: '← Tablas' }));
    expect(await screen.findByRole('button', { name: /clientes/ })).toBeTruthy();
  });

  it('runs a query from the console and shows the answer', async () => {
    await explorer();
    fireEvent.click(screen.getByRole('button', { name: 'Consulta' }));
    fireEvent.change(screen.getByLabelText('Consulta SQL'), {
      target: { value: 'SELECT count(*) AS total FROM clientes' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ejecutar' }));
    expect(await screen.findByText('42')).toBeTruthy();
    expect(screen.getByText(/1 filas · 7 ms/)).toBeTruthy();
    expect(calls.at(-1)).toEqual({
      method: 'POST',
      path: '/api/projects/p1/database/query',
      body: { sql: 'SELECT count(*) AS total FROM clientes' },
    });
  });

  it('Ctrl+Enter runs it too, and an error is shown as it came', async () => {
    await explorer();
    fireEvent.click(screen.getByRole('button', { name: 'Consulta' }));
    failure = { status: 400, error: 'not_allowed', message: 'Este panel solo lee: usa SELECT.' };
    fireEvent.keyDown(screen.getByLabelText('Consulta SQL'), { key: 'Enter', ctrlKey: true });
    expect(await screen.findByText('Este panel solo lee: usa SELECT.')).toBeTruthy();
  });

  it('a network problem on the table list says what to check, and can be retried', async () => {
    status = SOME;
    failure = {
      status: 502,
      error: 'unreachable',
      message: 'No se pudo llegar a la base de datos. Revisa la misma red de Docker.',
    };
    card();
    fireEvent.click(await screen.findByRole('button', { name: 'Explorar' }));
    expect(await screen.findByText(/misma red de Docker/)).toBeTruthy();
    failure = null;
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByRole('button', { name: /clientes/ })).toBeTruthy();
  });

  it('Probar conexión warns when the user is a superuser or can write', async () => {
    await explorer();
    testAnswer = {
      version: 'PostgreSQL 16.2',
      database: 'tienda',
      user: 'postgres',
      superuser: true,
      canWrite: true,
    };
    fireEvent.click(screen.getByRole('button', { name: 'Probar conexión' }));
    expect(await screen.findByText(/superusuario/)).toBeTruthy();
    testAnswer = { ...testAnswer, superuser: false, canWrite: true };
    fireEvent.click(screen.getByRole('button', { name: 'Probar conexión' }));
    expect(await screen.findByText(/puede/)).toBeTruthy();
    testAnswer = { ...testAnswer, canWrite: false };
    fireEvent.click(screen.getByRole('button', { name: 'Probar conexión' }));
    await waitFor(() => expect(screen.queryByText(/puede/)).toBeNull());
    expect(screen.getByText(/Conectado como/)).toBeTruthy();
  });
});
