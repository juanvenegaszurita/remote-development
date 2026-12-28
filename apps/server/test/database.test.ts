import { randomBytes } from 'node:crypto';
import BetterSqlite3, { type Database } from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { Vault } from '../src/credentials/vault.js';
import { migrate } from '../src/db/migrate.js';
import {
  assertReadable,
  cellText,
  classify,
  DatabaseError,
  isForbiddenAddress,
  quoteIdentifier,
  safeAddress,
  scrub,
} from '../src/database/guard.js';
import type { PgConfig, PgSession, RawResult } from '../src/database/postgres.js';
import { createDatabaseService, type WriteEvent } from '../src/database/service.js';
import { openAccess, testAdmin } from './helpers/auth.js';

const PASSWORD = 'sup3r-secret-pw';

describe('addresses the panel never connects to (F32)', () => {
  it('refuses the pod itself, link-local and reserved addresses', () => {
    for (const bad of [
      '127.0.0.1',
      '127.1.2.3',
      '0.0.0.0',
      '169.254.169.254',
      '224.0.0.1',
      '::1',
      '::',
      'fe80::1',
      '::ffff:127.0.0.1',
      'ff02::1',
    ]) {
      expect(isForbiddenAddress(bad), bad).toBe(true);
    }
  });

  it('allows the addresses of a Docker network', () => {
    for (const good of ['172.18.0.5', '10.0.3.7', '192.168.1.20', '8.8.8.8', 'fd00::5']) {
      expect(isForbiddenAddress(good), good).toBe(false);
    }
  });

  it('checks every address a name resolves to, and connects to the one it checked', async () => {
    expect(await safeAddress('db-abc', async () => ['172.18.0.5'])).toBe('172.18.0.5');
    await expect(
      safeAddress('x', async () => ['172.18.0.5', '169.254.169.254']),
    ).rejects.toMatchObject({
      code: 'host_blocked',
    });
    // A name that now points at the pod itself.
    await expect(safeAddress('rebind.example', async () => ['127.0.0.1'])).rejects.toMatchObject({
      code: 'host_blocked',
    });
    await expect(safeAddress('LOCALHOST', async () => ['10.0.0.1'])).rejects.toMatchObject({
      code: 'host_blocked',
    });
    await expect(safeAddress('10.1.1.1')).resolves.toBe('10.1.1.1');
    await expect(safeAddress('169.254.169.254')).rejects.toMatchObject({ code: 'host_blocked' });
  });

  it('a name that does not resolve says so', async () => {
    await expect(
      safeAddress('nope', async () => {
        throw new Error('ENOTFOUND');
      }),
    ).rejects.toMatchObject({ code: 'unreachable' });
    await expect(safeAddress('nope', async () => [])).rejects.toMatchObject({
      code: 'unreachable',
    });
  });
});

describe('the SQL gate (F32)', () => {
  it('lets through what reads, with comments and parentheses before it', () => {
    for (const sql of [
      'select 1',
      '  SELECT * FROM users',
      'WITH a AS (SELECT 1) SELECT * FROM a',
      'show server_version',
      'EXPLAIN SELECT 1',
      'table users',
      'values (1), (2)',
      '-- una nota\nselect 1',
      '/* x */ /* y */ select 1',
      '(select 1) union (select 2)',
    ]) {
      expect(() => assertReadable(sql), sql).not.toThrow();
    }
  });

  it('refuses what changes things or runs programs, before connecting', () => {
    for (const sql of [
      'INSERT INTO a VALUES (1)',
      'update a set b = 1',
      'DELETE FROM a',
      'drop table a',
      'TRUNCATE a',
      "COPY a TO PROGRAM 'x'",
      'CALL f()',
      'DO $$ BEGIN END $$',
      'COMMIT',
      'BEGIN',
      'SET ROLE x',
      'GRANT ALL ON a TO b',
      'CREATE TABLE a (b int)',
      '-- select\ndelete from a',
      '/* select */ drop table a',
      '',
      '   ',
      '1; select 1',
    ]) {
      expect(() => assertReadable(sql), sql).toThrow(DatabaseError);
    }
    expect(() => assertReadable('a'.repeat(20_001))).toThrow(DatabaseError);
    expect(() => assertReadable('select \0')).toThrow(DatabaseError);
  });

  it('quotes names, shows cells as text and cuts long ones', () => {
    expect(quoteIdentifier('users')).toBe('"users"');
    expect(quoteIdentifier('a"; DROP TABLE x; --')).toBe('"a""; DROP TABLE x; --"');
    expect(cellText(null)).toEqual({ text: null, cut: false });
    expect(cellText(12)).toEqual({ text: '12', cut: false });
    expect(cellText(true).text).toBe('true');
    expect(cellText(10n).text).toBe('10');
    expect(cellText(new Date('2026-01-02T03:04:05.000Z')).text).toBe('2026-01-02T03:04:05.000Z');
    expect(cellText({ a: [1, 2] }).text).toBe('{"a":[1,2]}');
    expect(cellText(Buffer.from([1, 255])).text).toBe('\\x01ff');
    const long = cellText('x'.repeat(5_000));
    expect(long.cut).toBe(true);
    expect(long.text?.length).toBe(2_001);
  });

  it('takes the password and any connection string out of a message', () => {
    expect(scrub(`password "${PASSWORD}" failed for user x`, [PASSWORD])).not.toContain(PASSWORD);
    expect(scrub('could not connect to postgres://u:p@h:5432/db', [])).toBe(
      'could not connect to postgres://…',
    );
  });
});

type Handler = (sql: string, values: unknown[], limit: number) => RawResult | Promise<RawResult>;

let db: Database;
let app: FastifyInstance;
let configs: PgConfig[];
let sqls: Array<{ sql: string; values: unknown[]; limit: number }>;
let closed: number;
let connectError: unknown;
let handler: Handler;
let resolved: string[];
let writes: Array<{ sql: string; commit: boolean }>;
let writeHandler: () => RawResult | Promise<RawResult>;
let events: WriteEvent[];
let database: ReturnType<typeof createDatabaseService>;

const result = (fields: string[], rows: unknown[][], more = false): RawResult => ({
  fields,
  rows,
  more,
});

beforeEach(() => {
  db = new BetterSqlite3(':memory:');
  db.pragma('foreign_keys = ON');
  migrate(db);
  db.prepare(
    "INSERT INTO projects (id, slug, name, repo_url, status) VALUES ('p1', 'tienda', 'Tienda', 'https://github.com/a/b', 'ready')",
  ).run();
  db.prepare(
    "INSERT INTO projects (id, slug, name, repo_url, status) VALUES ('p2', 'vieja', 'Vieja', 'https://github.com/a/c', 'archived')",
  ).run();
  configs = [];
  sqls = [];
  closed = 0;
  connectError = null;
  resolved = ['172.18.0.5'];
  writes = [];
  events = [];
  writeHandler = () => ({ fields: [], rows: [], more: false, command: 'INSERT', rowCount: 2 });
  handler = () => result(['?column?'], [[1]]);
  const session: PgSession = {
    read: async (sql, values, limit) => {
      sqls.push({ sql, values, limit });
      return handler(sql, values, limit);
    },
    write: async (sql, _values, _limit, commit) => {
      writes.push({ sql, commit });
      return writeHandler();
    },
    close: async () => {
      closed += 1;
    },
  };
  const service = createDatabaseService({
    db,
    vault: new Vault(randomBytes(32)),
    lookup: async () => resolved,
    onWrite: (event) => events.push(event),
    connector: async (config) => {
      configs.push(config);
      if (connectError) throw connectError;
      return session;
    },
  });
  database = service;
  app = buildApp({ auth: openAccess, projects: {} as never, database: service });
});
afterEach(async () => {
  await app.close();
  db.close();
});

const save = (body: object, id = 'p1') =>
  app.inject({ method: 'PUT', url: `/api/projects/${id}/database`, payload: body });
const config = {
  host: 'k0abc-postgres',
  port: 5432,
  database: 'tienda',
  username: 'lector',
  password: PASSWORD,
  ssl: 'disable',
};
const configured = async () => {
  expect((await save(config)).statusCode).toBe(200);
};
const get = (path: string, id = 'p1') =>
  app.inject({ method: 'GET', url: `/api/projects/${id}/database${path}` });
const query = (sql: string) =>
  app.inject({ method: 'POST', url: '/api/projects/p1/database/query', payload: { sql } });

describe('the saved connection (F32)', () => {
  it('starts with nothing, and saving never gives the password back', async () => {
    expect((await get('')).json()).toEqual({ configured: false, config: null });
    const response = await save(config);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      configured: true,
      config: {
        host: 'k0abc-postgres',
        port: 5432,
        database: 'tienda',
        username: 'lector',
        ssl: 'disable',
        hasPassword: true,
      },
    });
    expect(response.body).not.toContain(PASSWORD);
    expect((await get('')).body).not.toContain(PASSWORD);
  });

  it('keeps the password encrypted at rest', async () => {
    await configured();
    const row = db.prepare('SELECT * FROM project_databases').get() as Record<string, unknown>;
    expect(JSON.stringify(row)).not.toContain(PASSWORD);
    expect(Buffer.from(row['password_ciphertext'] as Buffer).toString('utf8')).not.toContain(
      PASSWORD,
    );
  });

  it('an update without a password keeps the saved one; with one, replaces it', async () => {
    await configured();
    const kept = await save({ ...config, password: undefined, database: 'otra' });
    expect(kept.json().config).toMatchObject({ database: 'otra', hasPassword: true });
    await app.inject({ method: 'POST', url: '/api/projects/p1/database/test' });
    expect(configs.at(-1)?.password).toBe(PASSWORD);
    await save({ ...config, password: 'nueva-clave' });
    await app.inject({ method: 'POST', url: '/api/projects/p1/database/test' });
    expect(configs.at(-1)?.password).toBe('nueva-clave');
  });

  it('a database without password is possible', async () => {
    expect((await save({ ...config, password: undefined })).json().config.hasPassword).toBe(false);
  });

  it('can be removed', async () => {
    await configured();
    const response = await app.inject({ method: 'DELETE', url: '/api/projects/p1/database' });
    expect(response.json()).toEqual({ configured: false, config: null });
    expect(
      (await app.inject({ method: 'POST', url: '/api/projects/p1/database/test' })).statusCode,
    ).toBe(409);
  });

  it('refuses this very pod and reserved addresses when saving', async () => {
    for (const host of ['localhost', '127.0.0.1', '169.254.169.254', '0.0.0.0', '::1']) {
      const response = await save({ ...config, host });
      expect(response.statusCode, host).toBe(400);
      expect(response.json().error).toBe('host_blocked');
    }
    expect((await get('')).json().configured).toBe(false);
  });

  it('validates the fields and says which one is wrong', async () => {
    const cases: Array<[object, string]> = [
      [{ ...config, host: '' }, 'host'],
      [{ ...config, host: 'a b;c' }, 'host'],
      [{ ...config, port: 0 }, 'port'],
      [{ ...config, port: 70000 }, 'port'],
      [{ ...config, database: '' }, 'database'],
      [{ ...config, username: '' }, 'username'],
      [{ ...config, ssl: 'maybe' }, 'ssl'],
    ];
    for (const [body, field] of cases) {
      const response = await save(body);
      expect(response.statusCode, field).toBe(400);
      expect(response.json().field, field).toBe(field);
    }
  });

  it('an unknown or archived project is not found', async () => {
    expect((await get('', 'nope')).statusCode).toBe(404);
    expect((await get('', 'p2')).statusCode).toBe(404);
    expect((await save(config, 'p2')).statusCode).toBe(404);
  });
});

describe('connecting (F32)', () => {
  it('connects to the address it checked, with the saved data, and closes after', async () => {
    await configured();
    const response = await app.inject({ method: 'POST', url: '/api/projects/p1/database/test' });
    expect(response.statusCode).toBe(200);
    expect(configs).toEqual([
      {
        address: '172.18.0.5',
        servername: 'k0abc-postgres',
        port: 5432,
        database: 'tienda',
        user: 'lector',
        password: PASSWORD,
        tls: false,
        readOnly: true,
      },
    ]);
    expect(closed).toBe(1);
  });

  it('TLS is on only when asked', async () => {
    await save({ ...config, ssl: 'require' });
    await app.inject({ method: 'POST', url: '/api/projects/p1/database/test' });
    expect(configs[0]?.tls).toBe(true);
  });

  it('a name that now resolves to the pod itself is not connected to', async () => {
    await configured();
    resolved = ['127.0.0.1'];
    const response = await app.inject({ method: 'POST', url: '/api/projects/p1/database/test' });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe('host_blocked');
    expect(configs).toEqual([]);
  });

  it('without a saved connection there is nothing to open', async () => {
    const response = await get('/tables');
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe('not_configured');
    expect(configs).toEqual([]);
  });

  it('tells about the user: version, and whether the role could write or is a superuser', async () => {
    await configured();
    handler = (sql) =>
      sql.includes('current_user,')
        ? result(
            ['version', 'current_user', 'current_database'],
            [['PostgreSQL 16.2', 'lector', 'tienda']],
          )
        : result(['superuser', 'can_write'], [[true, true]]);
    const response = await app.inject({ method: 'POST', url: '/api/projects/p1/database/test' });
    expect(response.json()).toEqual({
      version: 'PostgreSQL 16.2',
      user: 'lector',
      database: 'tienda',
      superuser: true,
      canWrite: true,
    });
  });
});

describe('browsing (F32)', () => {
  it('lists the tables without the system schemas', async () => {
    await configured();
    handler = () =>
      result(
        ['s', 'n', 'k', 'e', 'b'],
        [
          ['public', 'clientes', 'r', 120, 16384],
          ['public', 'v_ventas', 'v', -1, 0],
        ],
      );
    const response = await get('/tables');
    expect(response.json()).toEqual({
      tables: [
        { schema: 'public', name: 'clientes', kind: 'table', estimatedRows: 120, bytes: 16384 },
        { schema: 'public', name: 'v_ventas', kind: 'view', estimatedRows: -1, bytes: 0 },
      ],
      truncated: false,
    });
    expect(sqls[0]?.sql).toContain("NOT IN ('pg_catalog', 'information_schema')");
  });

  it('shows a page of a table with its columns, and says if there is more', async () => {
    await configured();
    handler = (sql) => {
      if (sql.includes('FROM pg_class')) return result(['?'], [[1]]);
      if (sql.includes('information_schema.columns')) {
        return result(
          ['c', 't', 'n'],
          [
            ['id', 'integer', 'NO'],
            ['nombre', 'text', 'YES'],
          ],
        );
      }
      return result(
        ['id', 'nombre'],
        [
          [1, 'Ana'],
          [2, null],
        ],
        true,
      );
    };
    const response = await get('/table?schema=public&name=clientes&page=2');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      schema: 'public',
      name: 'clientes',
      page: 2,
      pageSize: 100,
      hasMore: true,
      columns: [
        { name: 'id', type: 'integer', nullable: false },
        { name: 'nombre', type: 'text', nullable: true },
      ],
      rows: [
        ['1', 'Ana'],
        ['2', null],
      ],
      truncated: true,
      durationMs: expect.any(Number),
    });
    const select = sqls.at(-1);
    expect(select?.sql).toBe('SELECT * FROM "public"."clientes" OFFSET 200');
    expect(select?.limit).toBe(100);
  });

  it('only opens a table the catalog has, and never puts a name in the SQL unquoted', async () => {
    await configured();
    handler = (sql) => (sql.includes('FROM pg_class') ? result(['?'], []) : result(['x'], []));
    const response = await get(
      `/table?schema=public&name=${encodeURIComponent('x"; DROP TABLE clientes; --')}`,
    );
    expect(response.statusCode).toBe(404);
    // The name went as a parameter to the catalog, and nothing else ran.
    expect(sqls).toHaveLength(1);
    expect(sqls[0]?.values).toEqual(['public', 'x"; DROP TABLE clientes; --']);

    sqls.length = 0;
    handler = (sql) => (sql.includes('FROM pg_class') ? result(['?'], [[1]]) : result(['x'], []));
    await get(`/table?schema=public&name=${encodeURIComponent('a"b')}`);
    expect(sqls.at(-1)?.sql).toBe('SELECT * FROM "public"."a""b" OFFSET 0');
  });

  it('a bad page or missing name is a bad request', async () => {
    await configured();
    expect((await get('/table?schema=public')).statusCode).toBe(400);
    expect((await get('/table?schema=public&name=a&page=-1')).statusCode).toBe(400);
    expect((await get('/table?schema=public&name=a&page=x')).statusCode).toBe(400);
  });
});

describe('the console (F32)', () => {
  it('runs a query as text, in one statement, with the row limit', async () => {
    await configured();
    handler = () =>
      result(
        ['id', 'nombre'],
        [
          [1, 'Ana'],
          [2, 'Luis'],
        ],
      );
    const response = await query('SELECT id, nombre FROM clientes');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      columns: [{ name: 'id' }, { name: 'nombre' }],
      rows: [
        ['1', 'Ana'],
        ['2', 'Luis'],
      ],
      truncated: false,
    });
    expect(sqls).toEqual([{ sql: 'SELECT id, nombre FROM clientes', values: [], limit: 500 }]);
    expect(closed).toBe(1);
  });

  it('refuses a query that writes while the project is read only, without opening a connection', async () => {
    await configured();
    for (const sql of ['DELETE FROM clientes', 'DROP TABLE clientes', 'INSERT INTO a VALUES (1)']) {
      const response = await query(sql);
      expect(response.statusCode, sql).toBe(409);
      expect(response.json().error).toBe('write_disabled');
    }
    // These never run, in any mode.
    for (const sql of ["COPY clientes TO PROGRAM 'id'", 'COMMIT', 'BEGIN']) {
      const response = await query(sql);
      expect(response.statusCode, sql).toBe(400);
      expect(response.json().error).toBe('not_allowed');
    }
    expect(configs).toEqual([]);
    expect(writes).toEqual([]);
  });

  it('hands the text over whole, to be run as one statement (the connection refuses two)', async () => {
    await configured();
    await query('SELECT 1; DROP TABLE clientes');
    // Whatever it is, it is one text with no parameters: the extended protocol decides.
    expect(sqls).toEqual([{ sql: 'SELECT 1; DROP TABLE clientes', values: [], limit: 500 }]);
  });

  it('says when there are more rows than the panel shows, and cuts long cells', async () => {
    await configured();
    handler = () => result(['a'], [['x'.repeat(5_000)]], true);
    const response = await query('select a from t');
    expect(response.json().truncated).toBe(true);
    expect(response.json().rows[0][0]).toHaveLength(2_001);
  });

  it('a body without a query is a bad request', async () => {
    await configured();
    const response = await app.inject({
      method: 'POST',
      url: '/api/projects/p1/database/query',
      payload: {},
    });
    expect(response.statusCode).toBe(400);
  });
});

describe('what goes wrong (F32)', () => {
  const failing = (error: object) => {
    handler = () => {
      throw Object.assign(new Error((error as { message?: string }).message ?? 'x'), error);
    };
  };

  it('maps what Postgres and the network say, and closes the connection anyway', async () => {
    await configured();
    const cases: Array<[object, number, string]> = [
      [{ code: '28P01', message: `password authentication failed for user "lector"` }, 502, 'auth'],
      [{ code: '3D000', message: 'database "x" does not exist' }, 502, 'no_database'],
      [{ code: '57014', message: 'canceling statement due to statement timeout' }, 504, 'timeout'],
      [
        { code: '25006', message: 'cannot execute INSERT in a read-only transaction' },
        400,
        'read_only',
      ],
      [{ code: '42P01', message: 'relation "x" does not exist' }, 400, 'bad_query'],
      [{ code: '42601', message: 'syntax error at or near "SELEC"' }, 400, 'bad_query'],
      [{ message: 'Query read timeout' }, 504, 'timeout'],
    ];
    for (const [error, status, code] of cases) {
      failing(error);
      closed = 0;
      const response = await query('select 1');
      expect(response.statusCode, code).toBe(status);
      expect(response.json().error, code).toBe(code);
      expect(closed, code).toBe(1);
    }
  });

  it('a query that fails shows what Postgres said', async () => {
    await configured();
    failing({ code: '42P01', message: 'relation "clientez" does not exist' });
    const response = await query('select * from clientez');
    expect(response.json().message).toContain('relation "clientez" does not exist');
  });

  it('a host that cannot be reached says what to check about the network', async () => {
    await configured();
    connectError = Object.assign(new Error('connect ECONNREFUSED 172.18.0.5:5432'), {
      code: 'ECONNREFUSED',
    });
    const response = await app.inject({ method: 'POST', url: '/api/projects/p1/database/test' });
    expect(response.statusCode).toBe(502);
    expect(response.json().error).toBe('unreachable');
    expect(response.json().message).toMatch(/misma red de Docker/);
    expect(response.json().message).toContain('ECONNREFUSED');
  });

  it('never lets the password out, even if a message carries it', async () => {
    await configured();
    failing({
      code: '28P01',
      message: `fallo con la clave ${PASSWORD} en postgres://lector:${PASSWORD}@h/db`,
    });
    const response = await query('select 1');
    expect(response.body).not.toContain(PASSWORD);
    expect(response.body).not.toContain('lector:');
  });

  it('too many queries at once for one project are told to wait', async () => {
    await configured();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    handler = async () => {
      await gate;
      return result(['a'], [[1]]);
    };
    const first = [query('select 1'), query('select 2'), query('select 3')];
    await new Promise((resolve) => setTimeout(resolve, 20));
    const fourth = await query('select 4');
    expect(fourth.statusCode).toBe(429);
    expect(fourth.json().error).toBe('busy');
    release();
    for (const response of await Promise.all(first)) expect(response.statusCode).toBe(200);
    // And it is free again.
    handler = () => result(['a'], [[1]]);
    expect((await query('select 5')).statusCode).toBe(200);
  });
});

describe('classifying a statement (F33)', () => {
  it('reads, writes, and what never runs', () => {
    expect(classify('  select 1').kind).toBe('read');
    expect(classify('-- nota\n(select 1)').kind).toBe('read');
    for (const sql of [
      'insert into a values (1)',
      'UPDATE a SET b = 1',
      'delete from a',
      'create table a (b int)',
      'alter table a add c int',
      'drop table a',
      'truncate a',
      'grant select on a to b',
      'WITH x AS (SELECT 1) ',
    ]) {
      expect(classify(sql).kind, sql).toBe(sql.startsWith('WITH') ? 'read' : 'write');
    }
    for (const sql of [
      'begin',
      'COMMIT',
      'rollback',
      'savepoint a',
      'release a',
      'start transaction',
      'end',
      'abort',
      'prepare t as select 1',
      "copy a to program 'x'",
      '',
      '  ',
      '123',
      '\\dt',
    ]) {
      expect(() => classify(sql), sql).toThrow(DatabaseError);
    }
  });
});

describe('the write mode (F33)', () => {
  const mode = (readOnly: unknown) =>
    app.inject({ method: 'PATCH', url: '/api/projects/p1/database', payload: { readOnly } });
  const change = (sql: string, commit?: boolean) =>
    app.inject({
      method: 'POST',
      url: '/api/projects/p1/database/query',
      payload: { sql, ...(commit === undefined ? {} : { commit }) },
    });
  const writable = async () => {
    await configured();
    expect((await mode(false)).json().config.readOnly).toBe(false);
  };

  it('starts read only, and an admin turns it off and on', async () => {
    await configured();
    expect((await get('')).json().config.readOnly).toBe(true);
    const off = await mode(false);
    expect(off.statusCode).toBe(200);
    expect(off.json().config.readOnly).toBe(false);
    expect((await get('')).json().config.readOnly).toBe(false);
    expect((await mode(true)).json().config.readOnly).toBe(true);
  });

  it('the mode of a project that has no connection, or a bad body, is refused', async () => {
    expect((await mode(false)).statusCode).toBe(409);
    await configured();
    expect((await mode('si')).statusCode).toBe(400);
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: '/api/projects/nope/database',
          payload: { readOnly: false },
        })
      ).statusCode,
    ).toBe(404);
  });

  it('can be chosen when connecting, and saving again without saying keeps it safe', async () => {
    expect((await save({ ...config, readOnly: false })).json().config.readOnly).toBe(false);
    expect((await save({ ...config, readOnly: undefined })).json().config.readOnly).toBe(true);
  });

  it('a statement that changes data runs in a connection that can write, and is saved only if asked', async () => {
    await writable();
    const saved = await change('UPDATE clientes SET activo = false WHERE id < 3', true);
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ command: 'INSERT', rowCount: 2, committed: true });
    expect(writes).toEqual([
      { sql: 'UPDATE clientes SET activo = false WHERE id < 3', commit: true },
    ]);
    expect(configs.at(-1)?.readOnly).toBe(false);
    expect(closed).toBe(1);
  });

  it('without an explicit commit, it is run and undone', async () => {
    await writable();
    for (const commit of [undefined, false]) {
      writes.length = 0;
      const response = await change('DELETE FROM clientes', commit);
      expect(response.json().committed).toBe(false);
      expect(writes).toEqual([{ sql: 'DELETE FROM clientes', commit: false }]);
    }
  });

  it('what only reads keeps reading in a read-only connection, in any mode', async () => {
    await writable();
    await query('SELECT 1');
    expect(configs.at(-1)?.readOnly).toBe(true);
    expect(writes).toEqual([]);
    expect(sqls.at(-1)?.sql).toBe('SELECT 1');
    expect((await query('SELECT 1')).json()).not.toHaveProperty('committed');
  });

  it("the transaction is the panel's, and COPY never runs, even in write mode", async () => {
    await writable();
    for (const sql of ['COMMIT', 'BEGIN', 'ROLLBACK', "COPY a TO PROGRAM 'id'"]) {
      const response = await change(sql, true);
      expect(response.statusCode, sql).toBe(400);
      expect(response.json().error, sql).toBe('not_allowed');
    }
    expect(writes).toEqual([]);
  });

  it('only an admin changes data, even with the mode on; a member still reads', async () => {
    await writable();
    const member = buildApp({
      auth: { ...openAccess, authenticate: async () => ({ ...testAdmin, role: 'member' }) },
      projects: {} as never,
      database,
    });
    const asMember = (sql: string, commit = true) =>
      member.inject({
        method: 'POST',
        url: '/api/projects/p1/database/query',
        payload: { sql, commit },
      });
    const denied = await asMember('DELETE FROM clientes');
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error).toBe('admin_only');
    expect(writes).toEqual([]);
    expect((await asMember('SELECT 1')).statusCode).toBe(200);
    await member.close();
  });

  it('the log says what ran, never its text', async () => {
    await writable();
    const sql = "UPDATE usuarios SET clave = 'super-secreta' WHERE id = 1";
    await change(sql, true);
    expect(events).toEqual([
      {
        projectId: 'p1',
        command: 'INSERT',
        rowCount: 2,
        committed: true,
        ok: true,
        chars: sql.length,
      },
    ]);
    expect(JSON.stringify(events)).not.toContain('super-secreta');
  });

  it('a statement Postgres refuses is shown as it said, logged as failed, and nothing is left open', async () => {
    await writable();
    writeHandler = () => {
      throw Object.assign(new Error('duplicate key value violates unique constraint "u"'), {
        code: '23505',
      });
    };
    const response = await change('INSERT INTO clientes VALUES (1)', true);
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe('bad_query');
    expect(response.json().message).toContain('duplicate key');
    expect(closed).toBe(1);
    expect(events).toEqual([
      { projectId: 'p1', command: null, rowCount: null, committed: true, ok: false, chars: 31 },
    ]);
  });

  it('turning it back on stops the writes at once', async () => {
    await writable();
    await mode(true);
    const response = await change('DELETE FROM clientes', true);
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe('write_disabled');
    expect(writes).toEqual([]);
  });
});
