import { randomUUID } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import { OWNER_USER_ID, type CurrentUser, type UserDto, type UserRole } from '@devpod/shared';
import type { GoogleIdentity } from './google.js';

export const MAX_USERS = 100;

export type UserErrorCode =
  'user_not_found' | 'user_exists' | 'too_many_users' | 'user_from_env' | 'cannot_change_self';

export class UserError extends Error {
  override name = 'UserError';
  constructor(
    readonly code: UserErrorCode,
    message: string,
  ) {
    super(message);
  }
}

interface UserRow {
  id: string;
  email: string | null;
  name: string;
  role: UserRole;
  google_sub: string | null;
  created_at: string;
  last_login_at: string | null;
}

export interface UserStore {
  /** A user that can use the PWA, or undefined. */
  get(id: string): CurrentUser | undefined;
  byEmail(email: string): CurrentUser | undefined;
  /** People with a Google account (the owner of the password is not listed). */
  list(): UserDto[];
  add(email: string, role: UserRole): UserDto;
  setRole(id: string, role: UserRole, by: string): UserDto;
  remove(id: string, by: string): void;
  /** Who a Google login is, or null if that account was not invited. */
  googleLogin(identity: GoogleIdentity): CurrentUser | null;
}

const toCurrent = (row: UserRow): CurrentUser => ({
  id: row.id,
  email: row.email,
  name: row.name,
  role: row.role,
});

/**
 * People who can log in with Google. An admin invites an email; the first login ties it to that
 * Google account (its "sub"), and later logins match the account, not the email. ADMIN_EMAILS
 * are admins from the environment: added on start, always admin, not removable from the PWA.
 */
export function createUserStore(db: Database, adminEmails: readonly string[] = []): UserStore {
  const fromEnv = new Set(adminEmails.map((email) => email.trim().toLowerCase()));
  const q = {
    get: db.prepare<[string], UserRow>('SELECT * FROM users WHERE id = ?'),
    byEmail: db.prepare<[string], UserRow>('SELECT * FROM users WHERE email = ?'),
    bySub: db.prepare<[string], UserRow>('SELECT * FROM users WHERE google_sub = ?'),
    list: db.prepare<[string], UserRow>(
      'SELECT * FROM users WHERE id != ? ORDER BY role, email COLLATE NOCASE',
    ),
    count: db.prepare<[string], { n: number }>('SELECT COUNT(*) AS n FROM users WHERE id != ?'),
    insert: db.prepare<[string, string, UserRole]>(
      'INSERT INTO users (id, email, role) VALUES (?, ?, ?)',
    ),
    setRole: db.prepare<[UserRole, string]>('UPDATE users SET role = ? WHERE id = ?'),
    remove: db.prepare<[string]>('DELETE FROM users WHERE id = ?'),
    login: db.prepare<[string, string, string, string, string]>(
      `UPDATE users SET google_sub = ?, email = ?, name = ?, last_login_at = ? WHERE id = ?`,
    ),
  };

  const toDto = (row: UserRow): UserDto => ({
    ...toCurrent(row),
    email: row.email ?? '',
    fromEnv: row.email !== null && fromEnv.has(row.email.toLowerCase()),
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at,
  });

  const must = (id: string): UserRow => {
    const row = id === OWNER_USER_ID ? undefined : q.get.get(id);
    if (!row) throw new UserError('user_not_found', 'no such user');
    return row;
  };

  // The environment's admins exist and are admins on every start.
  db.transaction(() => {
    for (const email of fromEnv) {
      const row = q.byEmail.get(email);
      if (!row) q.insert.run(randomUUID(), email, 'admin');
      else if (row.role !== 'admin') q.setRole.run('admin', row.id);
    }
  })();

  return {
    get(id) {
      const row = q.get.get(id);
      return row ? toCurrent(row) : undefined;
    },
    byEmail(email) {
      const row = q.byEmail.get(email.trim().toLowerCase());
      return row ? toCurrent(row) : undefined;
    },
    list: () => q.list.all(OWNER_USER_ID).map(toDto),
    add(email, role) {
      const normalized = email.trim().toLowerCase();
      if (q.byEmail.get(normalized)) throw new UserError('user_exists', 'email already invited');
      if ((q.count.get(OWNER_USER_ID)?.n ?? 0) >= MAX_USERS) {
        throw new UserError('too_many_users', 'too many users');
      }
      const id = randomUUID();
      q.insert.run(id, normalized, role);
      return toDto(must(id));
    },
    setRole(id, role, by) {
      const row = must(id);
      if (id === by) throw new UserError('cannot_change_self', 'cannot change own role');
      if (toDto(row).fromEnv) throw new UserError('user_from_env', 'admin from ADMIN_EMAILS');
      q.setRole.run(role, id);
      return toDto(must(id));
    },
    remove(id, by) {
      const row = must(id);
      if (id === by) throw new UserError('cannot_change_self', 'cannot remove yourself');
      if (toDto(row).fromEnv) throw new UserError('user_from_env', 'admin from ADMIN_EMAILS');
      // Its login sessions go with it (ON DELETE CASCADE).
      q.remove.run(id);
    },
    googleLogin(identity) {
      const email = identity.email.toLowerCase();
      const at = new Date().toISOString();
      let row = q.bySub.get(identity.sub);
      if (!row) {
        const invited = q.byEmail.get(email);
        // An email already tied to another Google account is not taken over.
        if (!invited || invited.google_sub !== null || invited.id === OWNER_USER_ID) return null;
        row = invited;
      }
      // The account's email may have changed at Google; another user may hold the new one.
      const holder = q.byEmail.get(email);
      const nextEmail = holder && holder.id !== row.id ? row.email : email;
      if (nextEmail === null) return null;
      const name = identity.name || row.name;
      q.login.run(identity.sub, nextEmail, name, at, row.id);
      return toCurrent(must(row.id));
    },
  };
}
