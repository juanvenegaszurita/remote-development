// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { DatabaseStatus } from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseCard } from './components/DatabaseCard.js';
import { parsePostgresUrl } from './files/postgresUrl.js';
import { isReadingSql } from './files/sqlKind.js';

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
const CONFIG = {
  host: 'k0abc-postgres',
  port: 5432,
  database: 'tienda',
  username: 'lector',
  ssl: 'disable',
  hasPassword: true,
  readOnly: true,
  updatedAt: '2026-01-01T00:00:00.000Z',
} as const;
const SOME: DatabaseStatus = { configured: true, config: CONFIG };
const WRITABLE: DatabaseStatus = { configured: true, config: { ...CONFIG, readOnly: false } };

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
          readOnly: body?.['readOnly'] !== false,
          updatedAt: '',
        },
      };
      return json(status);
    }
    if (pathname.endsWith('/database') && method === 'PATCH' && status.config) {
      return json(
        (status = {
          configured: true,
          config: { ...status.config, readOnly: body?.['readOnly'] === true },
        }),
      );
    }
    if (pathname.endsWith('/database') && method === 'DELETE') return json((status = NONE));
    if (pathname.endsWith('/test')) return json(testAnswer);
    if (pathname.endsWith('/tables')) {
      return json({
        tables: [
          { schema: 'public', name: 'sinclave', kind: 'table', estimatedRows: 5, bytes: 8192 },
          { schema: 'public', name: 'clientes', kind: 'table', estimatedRows: 1200, bytes: 16384 },
          { schema: 'ventas', name: 'resumen', kind: 'view', estimatedRows: -1, bytes: 0 },
        ],
        truncated: false,
      });
    }
    if (pathname.endsWith('/table/row')) {
      return json({ rowCount: 1, committed: body?.['commit'] === true });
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
        // A table without a key (like a view) cannot be edited.
        primaryKey: searchParams.get('name') === 'sinclave' ? [] : ['id'],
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
    if (pathname.endsWith('/query') && !/^\s*select/i.test(String(body?.['sql']))) {
      return json({
        columns: [],
        rows: [],
        truncated: false,
        durationMs: 4,
        command: 'UPDATE',
        rowCount: 3,
        committed: body?.['commit'] === true,
        // A script says what each statement did.
        ...(String(body?.['sql'])
          .split(';')
          .filter((part) => part.trim() !== '').length > 1
          ? {
              statements: [
                { command: 'INSERT', rowCount: 1 },
                { command: 'UPDATE', rowCount: 2 },
                { command: 'DELETE', rowCount: 3 },
              ],
            }
          : {}),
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

describe('what a statement does (F33)', () => {
  it('tells the ones that only read from the ones that change data', () => {
    for (const sql of [
      'select 1',
      '  WITH a AS (SELECT 1) SELECT * FROM a',
      '-- x\nshow all',
      '(select 1)',
      'table t',
    ]) {
      expect(isReadingSql(sql), sql).toBe(true);
    }
    for (const sql of [
      'update a set b = 1',
      'DELETE FROM a',
      '/* x */ drop table a',
      'insert into a values (1)',
      '',
      '123',
    ]) {
      expect(isReadingSql(sql), sql).toBe(false);
    }
  });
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
      readOnly: true,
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

describe('the read-only mode (F33)', () => {
  const switchOf = () =>
    screen.getByRole('switch', { name: 'Modo solo lectura' }) as HTMLInputElement;

  it('is on by default, and the card says so', async () => {
    status = SOME;
    card();
    expect(await screen.findByText(/PostgreSQL · solo lectura/)).toBeTruthy();
    expect(switchOf().checked).toBe(true);
  });

  it('turning writes on asks first, and then the card says writes are on', async () => {
    status = SOME;
    card();
    await screen.findByText(/PostgreSQL · solo lectura/);
    fireEvent.click(switchOf());
    const ask = screen.getByRole('alertdialog');
    expect(within(ask).getByText(/cambian datos/)).toBeTruthy();
    // Nothing changes until it is confirmed.
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancelar' }));
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
    expect(switchOf().checked).toBe(true);

    fireEvent.click(switchOf());
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Activar escritura' }),
    );
    expect(await screen.findByText(/PostgreSQL · escritura activada/)).toBeTruthy();
    expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ readOnly: false });
    expect(switchOf().checked).toBe(false);
  });

  it('turning it back on needs no question', async () => {
    status = WRITABLE;
    card();
    await screen.findByText(/PostgreSQL · escritura activada/);
    fireEvent.click(switchOf());
    expect(await screen.findByText(/PostgreSQL · solo lectura/)).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ readOnly: true });
  });

  it('only an admin sees the switch', async () => {
    status = SOME;
    card(false);
    await screen.findByText(/PostgreSQL · solo lectura/);
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('the connection form has it checked, and what is chosen is sent', async () => {
    card();
    fireEvent.click(await screen.findByRole('button', { name: 'Conectar base de datos' }));
    const box = screen.getByRole('checkbox', { name: /Solo lectura/ }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.change(screen.getByLabelText(/Pegar la URL/), {
      target: { value: 'postgres://lector:clave@k0abc-postgres:5432/tienda' },
    });
    fireEvent.click(box);
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await screen.findByRole('button', { name: 'Explorar' });
    expect(calls.find((c) => c.method === 'PUT')?.body).toMatchObject({ readOnly: false });
  });
});

describe('the console with writes on (F33)', () => {
  const open = async (writable: boolean, isAdmin = true) => {
    status = writable ? WRITABLE : SOME;
    card(isAdmin);
    fireEvent.click(await screen.findByRole('button', { name: 'Explorar' }));
    await screen.findByRole('button', { name: /clientes/ });
    fireEvent.click(screen.getByRole('button', { name: 'Consulta' }));
  };
  const type = (sql: string) =>
    fireEvent.change(screen.getByLabelText('Consulta SQL'), { target: { value: sql } });
  const lastQuery = () => calls.filter((c) => c.path.endsWith('/query')).at(-1);

  it('warns that writes are on', async () => {
    await open(true);
    expect(screen.getByText(/Modo escritura activado/)).toBeTruthy();
    expect(
      screen.getByText(/Cualquier persona con acceso al proyecto puede ejecutar/),
    ).toBeTruthy();
  });

  it('a read keeps its plain button and sends no commit', async () => {
    await open(true);
    type('SELECT 1');
    expect(screen.queryByRole('button', { name: 'Probar sin guardar' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Ejecutar' }));
    await screen.findByText('42');
    expect(lastQuery()?.body).toEqual({ sql: 'SELECT 1' });
  });

  it('a statement that changes data can be tried without saving', async () => {
    await open(true);
    type('UPDATE clientes SET activo = false');
    fireEvent.click(screen.getByRole('button', { name: 'Probar sin guardar' }));
    expect(await screen.findByText(/UPDATE · 3 filas afectadas · no se guardó/)).toBeTruthy();
    expect(lastQuery()?.body).toEqual({ sql: 'UPDATE clientes SET activo = false', commit: false });
  });

  it('saving asks first, showing the statement, and sends nothing if it is cancelled', async () => {
    await open(true);
    type('DELETE FROM clientes WHERE id = 7');
    fireEvent.click(screen.getByRole('button', { name: 'Ejecutar y guardar' }));
    const ask = screen.getByRole('alertdialog');
    expect(within(ask).getByText('DELETE FROM clientes WHERE id = 7')).toBeTruthy();
    expect(within(ask).getByText(/no se puede deshacer/)).toBeTruthy();
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancelar' }));
    expect(calls.some((c) => c.path.endsWith('/query'))).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Ejecutar y guardar' }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Ejecutar y guardar' }),
    );
    expect(await screen.findByText(/UPDATE · 3 filas afectadas · guardado/)).toBeTruthy();
    expect(lastQuery()?.body).toEqual({ sql: 'DELETE FROM clientes WHERE id = 7', commit: true });
  });

  it('Ctrl+Enter on a statement that changes data asks too', async () => {
    await open(true);
    type('DROP TABLE clientes');
    fireEvent.keyDown(screen.getByLabelText('Consulta SQL'), { key: 'Enter', ctrlKey: true });
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    expect(calls.some((c) => c.path.endsWith('/query'))).toBe(false);
  });

  it('with writes off, a statement is sent as it is and the answer is shown', async () => {
    await open(false);
    expect(screen.queryByText(/Modo escritura activado/)).toBeNull();
    type('UPDATE clientes SET activo = false');
    expect(screen.queryByRole('button', { name: 'Ejecutar y guardar' })).toBeNull();
    failure = {
      status: 409,
      error: 'write_disabled',
      message: 'Este proyecto está en modo solo lectura: esa consulta cambia datos.',
    };
    fireEvent.click(screen.getByRole('button', { name: 'Ejecutar' }));
    expect(await screen.findByText(/modo solo lectura/)).toBeTruthy();
  });

  it('a member, not only an admin, can run and save statements while the mode is off', async () => {
    await open(true, false);
    type('UPDATE clientes SET activo = false');
    expect(screen.getByRole('button', { name: 'Probar sin guardar' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ejecutar y guardar' }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Ejecutar y guardar' }),
    );
    expect(await screen.findByText(/UPDATE · 3 filas afectadas · guardado/)).toBeTruthy();
    expect(lastQuery()?.body).toEqual({ sql: 'UPDATE clientes SET activo = false', commit: true });
  });

  it('a script of several statements is asked about as a whole, and each one is listed', async () => {
    await open(true);
    type("INSERT INTO a VALUES (1); UPDATE b SET c = 'x;y'; DELETE FROM d");
    fireEvent.click(screen.getByRole('button', { name: 'Ejecutar y guardar' }));
    const ask = screen.getByRole('alertdialog');
    expect(within(ask).getByText('¿Ejecutar el script y guardar?')).toBeTruthy();
    expect(within(ask).getByText(/3 sentencias y se ejecuta en una sola transacción/)).toBeTruthy();
    fireEvent.click(within(ask).getByRole('button', { name: 'Ejecutar y guardar' }));
    await screen.findByText(/guardado/);
    expect(lastQuery()?.body).toMatchObject({ commit: true });
    expect(screen.getByRole('list')).toBeTruthy();
  });

  it('two reads are a script too: they are asked about', async () => {
    await open(true);
    type('SELECT 1; SELECT 2');
    fireEvent.click(screen.getByRole('button', { name: 'Ejecutar y guardar' }));
    expect(screen.getByRole('alertdialog')).toBeTruthy();
  });

  it('a semicolon inside a string does not make a script', async () => {
    await open(true);
    type("SELECT 'a;b'");
    expect(screen.queryByRole('button', { name: 'Ejecutar y guardar' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Ejecutar' }));
    await screen.findByText('42');
    expect(lastQuery()?.body).toEqual({ sql: "SELECT 'a;b'" });
  });
});

describe('editing a cell of a table (F34)', () => {
  const openTable = async (writable: boolean, name = /clientes/) => {
    status = writable ? WRITABLE : SOME;
    card();
    fireEvent.click(await screen.findByRole('button', { name: 'Explorar' }));
    fireEvent.click(await screen.findByRole('button', { name }));
    await screen.findByText('integer');
  };
  const cell = (column: string, row: number) =>
    screen.getByRole('button', { name: `Editar ${column} de la fila ${row}` });
  const saves = () => calls.filter((c) => c.path.endsWith('/table/row'));

  it('with the project read only, the cells are not editable', async () => {
    await openTable(false);
    expect(screen.queryByRole('button', { name: /^Editar nombre/ })).toBeNull();
    expect(screen.queryByText(/Toca una celda para editarla/)).toBeNull();
  });

  it('with writes on, its cells can be touched, but not the primary key', async () => {
    await openTable(true);
    expect(screen.getByText(/Toca una celda para editarla/)).toBeTruthy();
    expect(cell('nombre', 1)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Editar id de/ })).toBeNull();
  });

  it('changes a value only after reviewing and confirming it', async () => {
    await openTable(true);
    fireEvent.click(cell('nombre', 1));
    const editor = screen.getByLabelText('Nuevo valor') as HTMLTextAreaElement;
    expect(editor.value).toBe('Ana');
    // Nothing to review until it changes.
    expect(
      (screen.getByRole('button', { name: 'Revisar cambio' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.change(editor, { target: { value: 'Ana María' } });
    fireEvent.click(screen.getByRole('button', { name: 'Revisar cambio' }));
    // The confirmation says which row, from what to what; nothing was sent yet.
    const ask = screen.getByRole('alertdialog');
    expect(within(ask).getByText('¿Guardar este cambio?')).toBeTruthy();
    expect(within(ask).getByText(/id = 1/)).toBeTruthy();
    expect(within(ask).getByText('Ana')).toBeTruthy();
    expect(within(ask).getByText('Ana María')).toBeTruthy();
    expect(saves()).toEqual([]);

    fireEvent.click(within(ask).getByRole('button', { name: 'Guardar cambio' }));
    await waitFor(() => expect(screen.queryByLabelText('Nuevo valor')).toBeNull());
    expect(saves()).toHaveLength(1);
    expect(saves()[0]?.body).toEqual({
      schema: 'public',
      name: 'clientes',
      key: { id: '1' },
      column: 'nombre',
      value: 'Ana María',
      commit: true,
    });
    // The table is read again.
    await waitFor(() =>
      expect(
        calls.filter((c) => c.path.startsWith('/api/projects/p1/database/table?')).length,
      ).toBe(2),
    );
  });

  it('cancelling the confirmation sends nothing and keeps what was typed', async () => {
    await openTable(true);
    fireEvent.click(cell('nombre', 1));
    fireEvent.change(screen.getByLabelText('Nuevo valor'), { target: { value: 'otro' } });
    fireEvent.click(screen.getByRole('button', { name: 'Revisar cambio' }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancelar' }),
    );
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect((screen.getByLabelText('Nuevo valor') as HTMLTextAreaElement).value).toBe('otro');
    expect(saves()).toEqual([]);
  });

  it('a value can be set to NULL, and a NULL cell starts as NULL', async () => {
    await openTable(true);
    fireEvent.click(cell('nombre', 1));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Dejar en NULL' }));
    fireEvent.click(screen.getByRole('button', { name: 'Revisar cambio' }));
    expect(within(screen.getByRole('alertdialog')).getByText('NULL')).toBeTruthy();
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Guardar cambio' }),
    );
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]?.body).toMatchObject({ value: null });

    cleanup();
    calls.length = 0;
    await openTable(true);
    fireEvent.click(cell('nombre', 2));
    expect(
      (screen.getByRole('checkbox', { name: 'Dejar en NULL' }) as HTMLInputElement).checked,
    ).toBe(true);
    expect((screen.getByLabelText('Nuevo valor') as HTMLTextAreaElement).disabled).toBe(true);
  });

  it('shows what the server says when it does not save, and lets it be tried again', async () => {
    await openTable(true);
    fireEvent.click(cell('nombre', 1));
    fireEvent.change(screen.getByLabelText('Nuevo valor'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Revisar cambio' }));
    failure = {
      status: 409,
      error: 'row_mismatch',
      message: 'El cambio habría tocado 0 filas y no 1: no se guardó nada.',
    };
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Guardar cambio' }),
    );
    expect(await screen.findByText(/no se guardó nada/)).toBeTruthy();
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    failure = null;
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Guardar cambio' }),
    );
    await waitFor(() => expect(screen.queryByLabelText('Nuevo valor')).toBeNull());
  });

  it('a table without a primary key says why it cannot be edited', async () => {
    await openTable(true, /sinclave/);
    expect(screen.getByText(/no tiene clave primaria/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Editar nombre/ })).toBeNull();
  });
});
