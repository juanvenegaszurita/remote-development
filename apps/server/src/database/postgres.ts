import pg from 'pg';
import Cursor from 'pg-cursor';

/** Where and how to connect, after the host was checked (F32). */
export interface PgConfig {
  /** The address already checked: the connection never resolves the name again. */
  address: string;
  /** The name the person wrote: for the certificate, when TLS is on. */
  servername: string;
  port: number;
  database: string;
  user: string;
  password: string;
  tls: boolean;
  /** `false` only for a statement that changes data (F33): the default transaction can write. */
  readOnly: boolean;
}

export interface RawResult {
  fields: string[];
  rows: unknown[][];
  /** There were more rows than `limit`. */
  more: boolean;
  /** What Postgres ran (`INSERT`, `SELECT`...) and how many rows it touched, if it said. */
  command?: string | null;
  rowCount?: number | null;
}

export interface PgSession {
  /**
   * One statement, in a read-only transaction that is always rolled back, with at most
   * `limit` rows. It goes by the extended protocol, which does not accept two statements in one
   * text, so a `COMMIT; ...` cannot get out of the transaction.
   */
  read(sql: string, values: unknown[], limit: number): Promise<RawResult>;
  /**
   * Statements that change data (F33, F34), one after the other in one transaction that is
   * saved with `commit` and undone without it (also if any of them fails). Each goes by the
   * extended protocol, one statement per text. With `expectRows`, the first one must touch
   * exactly that many rows, or nothing is saved (`RowMismatch`).
   */
  write(
    batch: Array<{ sql: string; values: unknown[] }>,
    limit: number,
    commit: boolean,
    expectRows?: number,
  ): Promise<RawResult[]>;
  close(): Promise<void>;
}

/** An edit that would not have changed exactly the rows it was meant to (F34). */
export class RowMismatch extends Error {
  override name = 'RowMismatch';
  constructor(
    readonly expected: number,
    readonly found: number | null,
  ) {
    super(`expected ${expected} rows, found ${found}`);
  }
}

/** Throws `RowMismatch` unless the first statement touched exactly `expectRows` rows. */
export function assertExpectedRows(results: RawResult[], expectRows: number | undefined): void {
  if (expectRows === undefined) return;
  const found = results[0]?.rowCount ?? null;
  if (found !== expectRows) throw new RowMismatch(expectRows, found);
}

/** A whole script may not run longer than this, whatever each statement takes. */
export const SCRIPT_TIMEOUT_MS = 30_000;

/** Opens a connection (tests give a fake one). */
export type PgConnector = (config: PgConfig) => Promise<PgSession>;

/** Seconds are short on purpose: this is a viewer, not a place for long jobs. */
export const CONNECT_TIMEOUT_MS = 8_000;
export const STATEMENT_TIMEOUT_MS = 10_000;

export const connectPostgres: PgConnector = async (config) => {
  const client = new pg.Client({
    host: config.address,
    port: config.port,
    database: config.database,
    user: config.user,
    password: config.password,
    // Encrypted but not verified: the certificates inside Coolify's network are its own.
    ssl: config.tls ? { rejectUnauthorized: false, servername: config.servername } : false,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    statement_timeout: STATEMENT_TIMEOUT_MS,
    query_timeout: STATEMENT_TIMEOUT_MS + 5_000,
    idle_in_transaction_session_timeout: 15_000,
    application_name: 'devpod',
    // Nothing the person types can start a read-write transaction by default, unless the
    // statement was accepted as one that changes data.
    ...(config.readOnly ? { options: '-c default_transaction_read_only=on' } : {}),
  });
  // An error of the socket between queries must not take the server down.
  client.on('error', () => undefined);
  await client.connect();

  /** One statement through a cursor: at most `limit` rows, and what Postgres said it ran. */
  const run = async (sql: string, values: unknown[], limit: number): Promise<RawResult> => {
    const cursor = client.query(new Cursor(sql, values, { rowMode: 'array' }));
    try {
      return await new Promise<RawResult>((resolve, reject) => {
        cursor.read(limit + 1, (error, rows, result) => {
          if (error) {
            reject(error);
            return;
          }
          const fields = (result?.fields ?? []).map((field) => field.name);
          const all = rows as unknown[][];
          resolve({
            fields,
            rows: all.slice(0, limit),
            more: all.length > limit,
            command: result?.command ?? null,
            rowCount: typeof result?.rowCount === 'number' ? result.rowCount : null,
          });
        });
      });
    } finally {
      await new Promise<void>((resolve) => {
        // The connection is closed right after: do not wait for a cursor that cannot answer.
        const timer = setTimeout(resolve, 1_000);
        cursor.close(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  };

  return {
    async read(sql, values, limit) {
      await client.query('BEGIN READ ONLY');
      try {
        return await run(sql, values, limit);
      } finally {
        await client.query('ROLLBACK').catch(() => undefined);
      }
    },
    async write(batch, limit, commit, expectRows) {
      await client.query('BEGIN');
      const results: RawResult[] = [];
      try {
        const deadline = Date.now() + SCRIPT_TIMEOUT_MS;
        for (const { sql, values } of batch) {
          if (Date.now() > deadline) {
            throw Object.assign(new Error('canceling statement due to statement timeout'), {
              code: '57014',
            });
          }
          results.push(await run(sql, values, limit));
        }
        assertExpectedRows(results, expectRows);
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      }
      // A failed COMMIT is a failure of the script: nothing was saved.
      await client.query(commit ? 'COMMIT' : 'ROLLBACK');
      return results;
    },
    close: () => client.end().catch(() => undefined),
  };
};
