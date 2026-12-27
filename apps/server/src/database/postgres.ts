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
}

export interface RawResult {
  fields: string[];
  rows: unknown[][];
  /** There were more rows than `limit`. */
  more: boolean;
}

export interface PgSession {
  /**
   * One statement, in a read-only transaction that is always rolled back, with at most
   * `limit` rows. It goes by the extended protocol, which does not accept two statements in one
   * text, so a `COMMIT; ...` cannot get out of the transaction.
   */
  read(sql: string, values: unknown[], limit: number): Promise<RawResult>;
  close(): Promise<void>;
}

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
    // Nothing the person types can start a read-write transaction by default.
    options: '-c default_transaction_read_only=on',
  });
  // An error of the socket between queries must not take the server down.
  client.on('error', () => undefined);
  await client.connect();

  return {
    async read(sql, values, limit) {
      await client.query('BEGIN READ ONLY');
      try {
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
              resolve({ fields, rows: all.slice(0, limit), more: all.length > limit });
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
      } finally {
        await client.query('ROLLBACK').catch(() => undefined);
      }
    },
    close: () => client.end().catch(() => undefined),
  };
};
