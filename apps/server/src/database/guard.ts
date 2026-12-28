import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { DB_CELL_LIMIT, DB_SQL_MAX } from '@devpod/shared';

export type DatabaseErrorCode =
  | 'project_not_found'
  | 'not_configured'
  | 'host_blocked'
  | 'unreachable'
  | 'auth'
  | 'no_database'
  | 'ssl'
  | 'timeout'
  | 'read_only'
  | 'bad_query'
  | 'not_allowed'
  | 'too_long'
  | 'table_not_found'
  | 'busy'
  /** The project is in read-only mode and the statement changes data (F33). */
  | 'write_disabled'
  /** Write mode is on, but only an admin runs statements that change data (F33). */
  | 'admin_only';

export class DatabaseError extends Error {
  override name = 'DatabaseError';
  constructor(
    readonly code: DatabaseErrorCode,
    /** For the person: what Postgres or the network said, without secrets. */
    readonly detail?: string,
  ) {
    super(code);
  }
}

/** Addresses the panel never connects to: this very pod, link-local ranges and metadata services. */
export function isForbiddenAddress(address: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  const ip = mapped?.[1] ?? address;
  if (isIP(ip) === 4) {
    const [a = 0, b = 0] = ip.split('.').map(Number);
    return (
      a === 127 || // loopback: the pod itself (this server, its own files and sockets)
      a === 0 || // "this network", also 0.0.0.0
      (a === 169 && b === 254) || // link-local, and the cloud metadata address
      a >= 224 // multicast and reserved
    );
  }
  const v6 = ip.toLowerCase();
  return (
    v6 === '::1' ||
    v6 === '::' ||
    v6.startsWith('fe8') ||
    v6.startsWith('fe9') ||
    v6.startsWith('fea') ||
    v6.startsWith('feb') || // fe80::/10 link-local
    v6.startsWith('ff') // multicast
  );
}

export type Lookup = (host: string) => Promise<string[]>;

const resolveAll: Lookup = async (host) =>
  (await dnsLookup(host, { all: true, verbatim: true })).map((entry) => entry.address);

/**
 * The address to connect to for `host`. Everything the name resolves to is checked, not just the
 * first one, and the connection goes to the address checked (not to the name again), so a name
 * that changes its answer between the check and the connection cannot reach a forbidden place.
 */
export async function safeAddress(host: string, lookup: Lookup = resolveAll): Promise<string> {
  const bare = host.replace(/^\[|\]$/g, '');
  if (/^localhost$/i.test(bare)) throw new DatabaseError('host_blocked');
  let addresses: string[];
  try {
    addresses = isIP(bare) ? [bare] : await lookup(bare);
  } catch {
    throw new DatabaseError('unreachable', `No se encontró el host «${host}».`);
  }
  const first = addresses[0];
  if (first === undefined) {
    throw new DatabaseError('unreachable', `No se encontró el host «${host}».`);
  }
  if (addresses.some(isForbiddenAddress)) throw new DatabaseError('host_blocked');
  return first;
}

/** Words a query can start with: they read. Everything else (INSERT, DROP, COPY, CALL...) is refused. */
const READING = new Set(['select', 'with', 'show', 'explain', 'table', 'values']);

/** The text without its leading comments, spaces and opening parentheses. */
function bodyOf(sql: string): string {
  let rest = sql;
  for (;;) {
    const next = rest
      .replace(/^\s+/, '')
      .replace(/^\(+/, '')
      .replace(/^--[^\n]*(\n|$)/, '')
      .replace(/^\/\*[\s\S]*?\*\//, '');
    if (next === rest) return rest;
    rest = next;
  }
}

/** The transaction is the panel's: a statement of the person cannot open, close or split it. */
const TRANSACTION_CONTROL = new Set([
  'begin',
  'start',
  'commit',
  'end',
  'rollback',
  'abort',
  'savepoint',
  'release',
  'prepare',
  'deallocate',
]);

/**
 * What a text is, for the panel (F33): `read` runs in a read-only transaction, whatever the mode;
 * `write` changes data and needs the write mode, an admin, and an explicit commit.
 */
export function classify(sql: string): { text: string; kind: 'read' | 'write' } {
  const text = sql.trim();
  if (text === '') throw new DatabaseError('not_allowed', 'Escribe una consulta.');
  if (text.length > DB_SQL_MAX || text.includes('\0')) throw new DatabaseError('too_long');
  const word = /^[A-Za-z]+/.exec(bodyOf(text))?.[0]?.toLowerCase() ?? '';
  if (READING.has(word)) return { text, kind: 'read' };
  if (TRANSACTION_CONTROL.has(word)) {
    throw new DatabaseError(
      'not_allowed',
      'La transacción la maneja el panel: no uses BEGIN, COMMIT, ROLLBACK ni SAVEPOINT. Para probar sin guardar, usa «Probar sin guardar».',
    );
  }
  if (word === 'copy') {
    throw new DatabaseError('not_allowed', 'COPY no se puede usar desde este panel.');
  }
  if (word === '') {
    throw new DatabaseError('not_allowed', 'Eso no empieza con una sentencia SQL.');
  }
  return { text, kind: 'write' };
}

/**
 * Only queries that read. This is not what protects the data (the server runs each one in a
 * read-only transaction, on a connection that cannot hold more than one statement); it turns the
 * mistake into a clear message, and keeps out `COPY ... TO PROGRAM` and the like.
 */
export function assertReadable(sql: string): string {
  const text = sql.trim();
  if (text === '') throw new DatabaseError('not_allowed', 'Escribe una consulta.');
  if (text.length > DB_SQL_MAX || text.includes('\0')) throw new DatabaseError('too_long');
  const word = /^[A-Za-z]+/.exec(bodyOf(text))?.[0]?.toLowerCase() ?? '';
  if (!READING.has(word)) {
    throw new DatabaseError(
      'not_allowed',
      'Este panel solo lee: usa SELECT, WITH, SHOW, EXPLAIN, TABLE o VALUES.',
    );
  }
  return text;
}

/** `"schema"."table"` for a name that is already known to exist. */
export const quoteIdentifier = (name: string): string => `"${name.replaceAll('"', '""')}"`;

/** A value of a row as text for the screen. */
export function cellText(value: unknown): { text: string | null; cut: boolean } {
  let text: string | null;
  if (value === null || value === undefined) text = null;
  else if (typeof value === 'string') text = value;
  else if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    text = String(value);
  } else if (value instanceof Date) {
    text = Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
  } else if (Buffer.isBuffer(value)) {
    text = `\\x${value.subarray(0, DB_CELL_LIMIT).toString('hex')}`;
  } else {
    try {
      text = JSON.stringify(value) ?? String(value);
    } catch {
      text = String(value);
    }
  }
  if (text !== null && text.length > DB_CELL_LIMIT) {
    return { text: `${text.slice(0, DB_CELL_LIMIT)}…`, cut: true };
  }
  return { text, cut: false };
}

/** Takes the password (and the connection string, if one slipped in) out of a message. */
export function scrub(message: string, secrets: string[]): string {
  let clean = message.replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, 'postgres://…');
  for (const secret of secrets) if (secret.length >= 3) clean = clean.replaceAll(secret, '…');
  return clean;
}
