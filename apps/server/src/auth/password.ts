import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import { OWNER_USER_ID } from '@devpod/shared';

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export type SessionMethod = 'password' | 'google';

export interface LoginSession {
  token: string;
  expiresAt: Date;
}

/** Login sessions of one method, in auth_sessions. Only a keyed hash of the token is stored. */
export interface SessionStore {
  readonly method: SessionMethod;
  create(userId: string): LoginSession;
  /** The user of a live session, or null. */
  userOf(token: string): string | null;
  logout(token: string): void;
}

export interface SessionStoreOptions {
  db: Database;
  method: SessionMethod;
  /** HMAC key of the tokens: changing it ends every session of this method. */
  key: Buffer;
  ttlMs?: number;
  now?: () => number;
}

export function createSessionStore(options: SessionStoreOptions): SessionStore {
  const { db, method, key } = options;
  const ttlMs = options.ttlMs ?? SESSION_TTL_MS;
  const now = options.now ?? Date.now;
  const hashToken = (token: string) =>
    createHmac('sha256', key).update(token, 'utf8').digest('base64url');
  const q = {
    insert: db.prepare<[string, string, string, string]>(
      'INSERT INTO auth_sessions (token_hash, user_id, method, expires_at) VALUES (?, ?, ?, ?)',
    ),
    get: db.prepare<[string, string, string], { user_id: string }>(
      'SELECT user_id FROM auth_sessions WHERE token_hash = ? AND method = ? AND expires_at > ?',
    ),
    remove: db.prepare<[string, string]>(
      'DELETE FROM auth_sessions WHERE token_hash = ? AND method = ?',
    ),
    purge: db.prepare<[string]>('DELETE FROM auth_sessions WHERE expires_at <= ?'),
  };
  return {
    method,
    create(userId) {
      q.purge.run(new Date(now()).toISOString());
      const token = randomBytes(32).toString('base64url');
      const expiresAt = new Date(now() + ttlMs);
      q.insert.run(hashToken(token), userId, method, expiresAt.toISOString());
      return { token, expiresAt };
    },
    userOf(token) {
      if (token === '' || token.length > 128) return null;
      return q.get.get(hashToken(token), method, new Date(now()).toISOString())?.user_id ?? null;
    },
    logout(token) {
      if (token === '' || token.length > 128) return;
      q.remove.run(hashToken(token), method);
    },
  };
}

export interface PasswordAuthOptions {
  db: Database;
  password: string;
  /** Mixed into the token key so a stolen database alone proves nothing. */
  masterKey: Buffer;
  ttlMs?: number;
  now?: () => number;
}

export interface PasswordAuth {
  /** A new session token of the owner if the password is right, otherwise null. */
  login(password: string): LoginSession | null;
  verify(token: string): boolean;
  logout(token: string): void;
  readonly sessions: SessionStore;
}

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest();

/**
 * Login with APP_PASSWORD, as the owner user. The cookie holds a random token; the table holds
 * an HMAC of it keyed by the master key and the password, so changing APP_PASSWORD ends every
 * password session.
 */
export function createPasswordAuth(options: PasswordAuthOptions): PasswordAuth {
  const { password } = options;
  const expected = sha256(password);
  const key = createHmac('sha256', options.masterKey)
    .update('devpod-auth-session\0', 'utf8')
    .update(password, 'utf8')
    .digest();
  const sessions = createSessionStore({
    db: options.db,
    method: 'password',
    key,
    ...(options.ttlMs === undefined ? {} : { ttlMs: options.ttlMs }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  return {
    sessions,
    login(attempt) {
      // Compare fixed-length digests: no timing hint about length or content.
      if (!timingSafeEqual(sha256(attempt), expected)) return null;
      return sessions.create(OWNER_USER_ID);
    },
    verify: (token) => sessions.userOf(token) !== null,
    logout: (token) => sessions.logout(token),
  };
}

/**
 * Failed logins per window, per client IP, plus a higher cap for everyone together. A
 * stranger guessing from one address cannot lock the owner out; many addresses still hit
 * the global cap.
 */
export class LoginLimiter {
  #byClient = new Map<string, number[]>();
  #all: number[] = [];

  constructor(
    readonly maxFailures = 10,
    readonly windowMs = 15 * 60 * 1000,
    readonly now: () => number = Date.now,
    readonly maxGlobalFailures = maxFailures * 10,
    /** Bound on remembered addresses; the oldest is forgotten first. */
    readonly maxClients = 10_000,
  ) {}

  /** Milliseconds until `client` may try again; 0 if allowed now. */
  retryAfterMs(client: string): number {
    const since = this.now() - this.windowMs;
    this.#all = this.#all.filter((t) => t > since);
    const mine = (this.#byClient.get(client) ?? []).filter((t) => t > since);
    if (mine.length === 0) this.#byClient.delete(client);
    else this.#byClient.set(client, mine);
    const wait = (list: number[], max: number) => {
      const oldest = list[list.length - max];
      return list.length < max || oldest === undefined ? 0 : oldest + this.windowMs - this.now();
    };
    return Math.max(wait(mine, this.maxFailures), wait(this.#all, this.maxGlobalFailures));
  }

  fail(client: string): void {
    const at = this.now();
    this.#all.push(at);
    const mine = this.#byClient.get(client) ?? [];
    this.#byClient.delete(client);
    this.#byClient.set(client, [...mine, at]);
    if (this.#byClient.size > this.maxClients) {
      const oldest = this.#byClient.keys().next().value;
      if (oldest !== undefined) this.#byClient.delete(oldest);
    }
  }

  /** After a right password: that client starts over; the global count stays. */
  reset(client: string): void {
    this.#byClient.delete(client);
  }
}
