import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Database } from 'better-sqlite3';

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface PasswordAuthOptions {
  db: Database;
  password: string;
  /** Mixed into the token key so a stolen database alone proves nothing. */
  masterKey: Buffer;
  ttlMs?: number;
  now?: () => number;
}

export interface PasswordAuth {
  /** A new session token if the password is right, otherwise null. */
  login(password: string): { token: string; expiresAt: Date } | null;
  verify(token: string): boolean;
  logout(token: string): void;
}

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest();

/**
 * Login with APP_PASSWORD. The cookie holds a random token; the table holds an HMAC of it
 * keyed by the master key and the password, so changing APP_PASSWORD ends every session.
 */
export function createPasswordAuth(options: PasswordAuthOptions): PasswordAuth {
  const { db, password } = options;
  const ttlMs = options.ttlMs ?? SESSION_TTL_MS;
  const now = options.now ?? Date.now;
  const expected = sha256(password);
  const tokenKey = createHmac('sha256', options.masterKey)
    .update('devpod-auth-session\0', 'utf8')
    .update(password, 'utf8')
    .digest();
  const hashToken = (token: string) =>
    createHmac('sha256', tokenKey).update(token, 'utf8').digest('base64url');

  const q = {
    insert: db.prepare<[string, string]>(
      'INSERT INTO auth_sessions (token_hash, expires_at) VALUES (?, ?)',
    ),
    get: db.prepare<[string, string], { token_hash: string }>(
      'SELECT token_hash FROM auth_sessions WHERE token_hash = ? AND expires_at > ?',
    ),
    remove: db.prepare<[string]>('DELETE FROM auth_sessions WHERE token_hash = ?'),
    purge: db.prepare<[string]>('DELETE FROM auth_sessions WHERE expires_at <= ?'),
  };

  return {
    login(attempt) {
      // Compare fixed-length digests: no timing hint about length or content.
      if (!timingSafeEqual(sha256(attempt), expected)) return null;
      const nowIso = new Date(now()).toISOString();
      q.purge.run(nowIso);
      const token = randomBytes(32).toString('base64url');
      const expiresAt = new Date(now() + ttlMs);
      q.insert.run(hashToken(token), expiresAt.toISOString());
      return { token, expiresAt };
    },
    verify(token) {
      if (token === '' || token.length > 128) return false;
      return q.get.get(hashToken(token), new Date(now()).toISOString()) !== undefined;
    },
    logout(token) {
      q.remove.run(hashToken(token));
    },
  };
}

/** Allows a few failed logins per window, for everyone together (the pod has one user). */
export class LoginLimiter {
  #failures: number[] = [];

  constructor(
    readonly maxFailures = 10,
    readonly windowMs = 15 * 60 * 1000,
    readonly now: () => number = Date.now,
  ) {}

  /** Milliseconds until the next attempt is allowed; 0 if allowed now. */
  retryAfterMs(): number {
    const since = this.now() - this.windowMs;
    this.#failures = this.#failures.filter((t) => t > since);
    const oldest = this.#failures[0];
    if (this.#failures.length < this.maxFailures || oldest === undefined) return 0;
    return oldest + this.windowMs - this.now();
  }

  fail(): void {
    this.#failures.push(this.now());
  }

  reset(): void {
    this.#failures = [];
  }
}
