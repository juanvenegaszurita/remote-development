import { isIP } from 'node:net';
import type { Database } from 'better-sqlite3';
import {
  DB_MAX_ROWS,
  DB_PAGE_SIZE,
  type DatabaseConfigInput,
  type DatabaseStatus,
  type DatabaseTest,
  type DbResult,
  type DbTableData,
  type DbTables,
} from '@devpod/shared';
import type { Vault } from '../credentials/vault.js';
import {
  cellText,
  classify,
  DatabaseError,
  isForbiddenAddress,
  quoteIdentifier,
  safeAddress,
  scrub,
  type Lookup,
} from './guard.js';
import { connectPostgres, type PgConnector, type PgSession, type RawResult } from './postgres.js';

export interface DatabaseServiceDeps {
  db: Database;
  vault: Vault;
  /** Tests give a fake connection. */
  connector?: PgConnector;
  /** Tests give a fake DNS. */
  lookup?: Lookup;
  /** A statement that changes data ran (never its text: it can carry secrets). */
  onWrite?: (event: WriteEvent) => void;
  now?: () => Date;
}

/** What the server logs of a statement that changes data (F33). */
export interface WriteEvent {
  projectId: string;
  command: string | null;
  rowCount: number | null;
  committed: boolean;
  ok: boolean;
  chars: number;
}

/** Who asks and what they accept, for a query (F33). */
export interface QueryOptions {
  /** Only an admin runs statements that change data. */
  isAdmin: boolean;
  /** Save what a statement changes; otherwise it is run and undone. */
  commit: boolean;
}

export interface DatabaseService {
  status(projectId: string): DatabaseStatus;
  /** Admins only (the route): it points the server at an address of its own network. */
  save(projectId: string, input: DatabaseConfigInput): DatabaseStatus;
  remove(projectId: string): void;
  /** Turns the read-only mode on or off (admins only, by the route). */
  setReadOnly(projectId: string, readOnly: boolean): DatabaseStatus;
  test(projectId: string): Promise<DatabaseTest>;
  tables(projectId: string): Promise<DbTables>;
  table(projectId: string, schema: string, name: string, page: number): Promise<DbTableData>;
  query(projectId: string, sql: string, options: QueryOptions): Promise<DbResult>;
}

interface Row {
  host: string;
  port: number;
  database: string;
  username: string;
  ssl: 'disable' | 'require';
  read_only: number;
  password_ciphertext: Buffer | null;
  password_iv: Buffer | null;
  password_auth_tag: Buffer | null;
  password_key_version: number | null;
  updated_at: string;
}

const KINDS = {
  r: 'table',
  v: 'view',
  m: 'materialized',
  p: 'partitioned',
  f: 'foreign',
} as const;
type Kind = (typeof KINDS)[keyof typeof KINDS];

/** Tables listed at most. */
const TABLE_LIST_LIMIT = 2_000;
/** At most this many connections of a project at a time: the panel asks for a few things at once. */
const MAX_PARALLEL = 3;
/** Characters of all the cells of one answer. */
const RESPONSE_CHARS = 2_000_000;
const MAX_PAGE = 100_000;

const SYSTEM_SCHEMAS = `n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\\_toast%' AND n.nspname NOT LIKE 'pg\\_temp%'`;

export function createDatabaseService(deps: DatabaseServiceDeps): DatabaseService {
  const { db, vault } = deps;
  const connect = deps.connector ?? connectPostgres;
  const now = deps.now ?? (() => new Date());
  const project = db.prepare<[string], { id: string }>(
    "SELECT id FROM projects WHERE id = ? AND status != 'archived'",
  );
  const find = db.prepare<[string], Row>('SELECT * FROM project_databases WHERE project_id = ?');
  const upsert = db.prepare(
    `INSERT INTO project_databases
       (project_id, host, port, database, username, ssl, read_only,
        password_ciphertext, password_iv, password_auth_tag, password_key_version, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (project_id) DO UPDATE SET
       host = excluded.host, port = excluded.port, database = excluded.database,
       username = excluded.username, ssl = excluded.ssl, read_only = excluded.read_only,
       password_ciphertext = excluded.password_ciphertext, password_iv = excluded.password_iv,
       password_auth_tag = excluded.password_auth_tag,
       password_key_version = excluded.password_key_version, updated_at = excluded.updated_at`,
  );
  const drop = db.prepare('DELETE FROM project_databases WHERE project_id = ?');
  const setMode = db.prepare(
    'UPDATE project_databases SET read_only = ?, updated_at = ? WHERE project_id = ?',
  );
  const running = new Map<string, number>();
  const context = (projectId: string) => `database:${projectId}`;

  function must(projectId: string): void {
    if (!project.get(projectId)) throw new DatabaseError('project_not_found');
  }

  const statusOf = (row: Row | undefined): DatabaseStatus =>
    row
      ? {
          configured: true,
          config: {
            host: row.host,
            port: row.port,
            database: row.database,
            username: row.username,
            ssl: row.ssl,
            hasPassword: row.password_ciphertext !== null,
            readOnly: row.read_only !== 0,
            updatedAt: row.updated_at,
          },
        }
      : { configured: false, config: null };

  function passwordOf(projectId: string, row: Row): string {
    if (!row.password_ciphertext || !row.password_iv || !row.password_auth_tag) return '';
    return vault.decrypt(
      {
        ciphertext: row.password_ciphertext,
        iv: row.password_iv,
        authTag: row.password_auth_tag,
        keyVersion: row.password_key_version ?? vault.keyVersion,
      },
      context(projectId),
    );
  }

  /** What went wrong, as the panel tells it. */
  function explain(error: unknown, secrets: string[]): DatabaseError {
    if (error instanceof DatabaseError) return error;
    const failure = error as { code?: unknown; message?: unknown };
    const code = typeof failure.code === 'string' ? failure.code : '';
    const message = scrub(typeof failure.message === 'string' ? failure.message : '', secrets);
    if (['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'].includes(code)) {
      return new DatabaseError('unreachable', message);
    }
    if (code === 'ETIMEDOUT' || /connection timeout|timeout expired/i.test(message)) {
      return new DatabaseError('unreachable', 'La conexión tardó demasiado.');
    }
    if (code === '28P01' || code === '28000') return new DatabaseError('auth', message);
    if (code === '3D000') return new DatabaseError('no_database', message);
    if (code === '57014' || /Query read timeout|statement timeout/i.test(message)) {
      return new DatabaseError('timeout');
    }
    if (code === '25006') return new DatabaseError('read_only', message);
    if (/does not support SSL|SSL|no encryption/i.test(message) && !/^\w{5}$/.test(code)) {
      return new DatabaseError('ssl', message);
    }
    // Five characters: a SQLSTATE from Postgres (syntax, missing table, permission...).
    if (/^[0-9A-Z]{5}$/.test(code)) return new DatabaseError('bad_query', message);
    return new DatabaseError('unreachable', message);
  }

  async function withSession<T>(
    projectId: string,
    job: (session: PgSession) => Promise<T>,
    /** A statement that changes data: the connection can write, the project must allow it. */
    write = false,
  ): Promise<T> {
    must(projectId);
    const row = find.get(projectId);
    if (!row) throw new DatabaseError('not_configured');
    if (write && row.read_only !== 0) throw new DatabaseError('write_disabled');
    if ((running.get(projectId) ?? 0) >= MAX_PARALLEL) throw new DatabaseError('busy');
    running.set(projectId, (running.get(projectId) ?? 0) + 1);
    const password = passwordOf(projectId, row);
    const secrets = password === '' ? [] : [password];
    let session: PgSession | undefined;
    try {
      const address = await safeAddress(row.host, deps.lookup);
      session = await connect({
        address,
        servername: row.host,
        port: row.port,
        database: row.database,
        user: row.username,
        password,
        tls: row.ssl === 'require',
        readOnly: !write,
      });
      return await job(session);
    } catch (error) {
      throw explain(error, secrets);
    } finally {
      await session?.close();
      const left = (running.get(projectId) ?? 1) - 1;
      if (left <= 0) running.delete(projectId);
      else running.set(projectId, left);
    }
  }

  /** Rows as text, within the size one answer may have. */
  function shape(raw: RawResult, started: number): DbResult {
    let cut = raw.more;
    let chars = 0;
    const rows: (string | null)[][] = [];
    for (const row of raw.rows) {
      const cells = row.map((value) => {
        const cell = cellText(value);
        if (cell.cut) cut = true;
        chars += cell.text?.length ?? 0;
        return cell.text;
      });
      if (chars > RESPONSE_CHARS) {
        cut = true;
        break;
      }
      rows.push(cells);
    }
    return {
      columns: raw.fields.map((name) => ({ name })),
      rows,
      truncated: cut,
      durationMs: Date.now() - started,
    };
  }

  return {
    status(projectId) {
      must(projectId);
      return statusOf(find.get(projectId));
    },

    save(projectId, input) {
      must(projectId);
      const bare = input.host.replace(/^\[|\]$/g, '');
      // A name that is this very pod, or a forbidden address, is refused already when saving.
      if (/^localhost$/i.test(bare) || (isIP(bare) !== 0 && isForbiddenAddress(bare))) {
        throw new DatabaseError('host_blocked');
      }
      const before = find.get(projectId);
      let secret: Pick<
        Row,
        'password_ciphertext' | 'password_iv' | 'password_auth_tag' | 'password_key_version'
      >;
      if (input.password === undefined || input.password === '') {
        // Left empty: the saved one stays (a first save with none means no password).
        secret = {
          password_ciphertext: before?.password_ciphertext ?? null,
          password_iv: before?.password_iv ?? null,
          password_auth_tag: before?.password_auth_tag ?? null,
          password_key_version: before?.password_key_version ?? null,
        };
      } else {
        const encrypted = vault.encrypt(input.password, context(projectId));
        secret = {
          password_ciphertext: encrypted.ciphertext,
          password_iv: encrypted.iv,
          password_auth_tag: encrypted.authTag,
          password_key_version: encrypted.keyVersion,
        };
      }
      upsert.run(
        projectId,
        input.host,
        input.port,
        input.database,
        input.username,
        input.ssl,
        input.readOnly ? 1 : 0,
        secret.password_ciphertext,
        secret.password_iv,
        secret.password_auth_tag,
        secret.password_key_version,
        now().toISOString(),
      );
      return statusOf(find.get(projectId));
    },

    remove(projectId) {
      must(projectId);
      drop.run(projectId);
    },

    setReadOnly(projectId, readOnly) {
      must(projectId);
      if (!find.get(projectId)) throw new DatabaseError('not_configured');
      setMode.run(readOnly ? 1 : 0, now().toISOString(), projectId);
      return statusOf(find.get(projectId));
    },

    test: (projectId) =>
      withSession(projectId, async (session) => {
        const info = await session.read(
          'SELECT version(), current_user, current_database()',
          [],
          1,
        );
        const [version, user, database] = info.rows[0] ?? [];
        const role = await session.read(
          `SELECT
             (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS superuser,
             COALESCE((SELECT bool_or(has_table_privilege(c.oid, 'INSERT,UPDATE,DELETE'))
                       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                       WHERE c.relkind IN ('r', 'p') AND ${SYSTEM_SCHEMAS}), false) AS can_write`,
          [],
          1,
        );
        const [superuser, canWrite] = role.rows[0] ?? [];
        return {
          version: String(version ?? ''),
          user: String(user ?? ''),
          database: String(database ?? ''),
          superuser: superuser === true,
          canWrite: canWrite === true,
        };
      }),

    tables: (projectId) =>
      withSession(projectId, async (session) => {
        const raw = await session.read(
          `SELECT n.nspname, c.relname, c.relkind::text, c.reltuples::float8,
                  pg_total_relation_size(c.oid)::float8
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE c.relkind IN ('r', 'v', 'm', 'p', 'f') AND ${SYSTEM_SCHEMAS}
           ORDER BY 1, 2`,
          [],
          TABLE_LIST_LIMIT,
        );
        return {
          tables: raw.rows.map(([schema, name, kind, estimate, bytes]) => ({
            schema: String(schema),
            name: String(name),
            kind: (KINDS[String(kind) as keyof typeof KINDS] ?? 'table') as Kind,
            estimatedRows: Number(estimate ?? -1),
            bytes: Number(bytes ?? 0),
          })),
          truncated: raw.more,
        };
      }),

    table: (projectId, schema, name, rawPage) =>
      withSession(projectId, async (session) => {
        const started = Date.now();
        const page = Math.min(Math.max(Math.trunc(rawPage) || 0, 0), MAX_PAGE);
        // The name comes from the person: it is only used if the catalog has it.
        const exists = await session.read(
          `SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ('r', 'v', 'm', 'p', 'f')`,
          [schema, name],
          1,
        );
        if (exists.rows.length === 0) throw new DatabaseError('table_not_found');
        const columns = await session.read(
          `SELECT column_name, data_type, is_nullable FROM information_schema.columns
           WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position`,
          [schema, name],
          1_000,
        );
        const raw = await session.read(
          `SELECT * FROM ${quoteIdentifier(schema)}.${quoteIdentifier(name)} OFFSET ${page * DB_PAGE_SIZE}`,
          [],
          DB_PAGE_SIZE,
        );
        const shaped = shape(raw, started);
        const info = new Map(
          columns.rows.map(([column, type, nullable]) => [
            String(column),
            { type: String(type), nullable: nullable === 'YES' },
          ]),
        );
        return {
          ...shaped,
          columns: shaped.columns.map((column) => ({ ...column, ...info.get(column.name) })),
          schema,
          name,
          page,
          pageSize: DB_PAGE_SIZE,
          hasMore: raw.more,
        };
      }),

    query: async (projectId, sql, options) => {
      must(projectId);
      const { text, kind } = classify(sql);
      if (kind === 'read') {
        return withSession(projectId, async (session) => {
          const started = Date.now();
          return shape(await session.read(text, [], DB_MAX_ROWS), started);
        });
      }
      // A statement that changes data: the mode of the project, then who asks, then the commit.
      const row = find.get(projectId);
      if (!row) throw new DatabaseError('not_configured');
      if (row.read_only !== 0) throw new DatabaseError('write_disabled');
      if (!options.isAdmin) throw new DatabaseError('admin_only');
      const committed = options.commit;
      const report = (partial: Pick<WriteEvent, 'command' | 'rowCount' | 'ok'>) =>
        deps.onWrite?.({ projectId, committed, chars: text.length, ...partial });
      try {
        const result = await withSession(
          projectId,
          async (session) => {
            const started = Date.now();
            const raw = await session.write(text, [], DB_MAX_ROWS, committed);
            return {
              ...shape(raw, started),
              command: raw.command ?? null,
              rowCount: raw.rowCount ?? null,
              committed,
            };
          },
          true,
        );
        report({ command: result.command, rowCount: result.rowCount, ok: true });
        return result;
      } catch (error) {
        report({ command: null, rowCount: null, ok: false });
        throw error;
      }
    },
  };
}
