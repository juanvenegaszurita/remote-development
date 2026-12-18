import type { Database } from 'better-sqlite3';
import type { CoolifyConnection } from '@devpod/shared';
import type { EncryptedSecret, Vault } from '../credentials/vault.js';
import { coolifyApiRoot } from '../deploy/coolify.js';

const SETTING = 'coolify_connection';
/** Authenticated data: the ciphertext does not decrypt as any other secret. */
const AAD = 'coolify_connection';

interface Stored {
  url: string;
  ciphertext: string;
  iv: string;
  authTag: string;
  keyVersion: number;
}

export interface CoolifyCredentials {
  /** Coolify's address as the person wrote it (the client adds /api/v1). */
  baseUrl: string;
  token: string;
  /** `saved` can create things; `environment` is the read-only token of the pod. */
  source: 'saved' | 'environment';
}

export interface CoolifyConnectionStore {
  /** The token to use: a saved one wins over the pod's variables. */
  current(): CoolifyCredentials | null;
  save(url: string, token: string): void;
  clear(): void;
  /** What the PWA may know: never the token. */
  summary(): CoolifyConnection;
}

/**
 * The Coolify connection (F20). A token with write permission is kept encrypted in the
 * database, like the Claude token: it can change everything in Coolify, so it never goes to the
 * PWA, to Claude or to a log. Without one, the read-only COOLIFY_API_* variables still follow
 * the deploys.
 */
export function createCoolifyConnection(options: {
  db: Database;
  vault: Vault;
  environment?: { url: string; token: string } | undefined;
}): CoolifyConnectionStore {
  const { db, vault } = options;
  const read = db.prepare<[string], { value: string }>(
    'SELECT value FROM app_settings WHERE key = ?',
  );
  const write = db.prepare<[string, string]>(
    `INSERT INTO app_settings (key, value) VALUES (?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  );
  const remove = db.prepare<[string]>('DELETE FROM app_settings WHERE key = ?');

  function saved(): CoolifyCredentials | null {
    const row = read.get(SETTING);
    if (!row) return null;
    try {
      const stored = JSON.parse(row.value) as Stored;
      const secret: EncryptedSecret = {
        ciphertext: Buffer.from(stored.ciphertext, 'base64'),
        iv: Buffer.from(stored.iv, 'base64'),
        authTag: Buffer.from(stored.authTag, 'base64'),
        keyVersion: stored.keyVersion,
      };
      return { baseUrl: stored.url, token: vault.decrypt(secret, AAD), source: 'saved' };
    } catch {
      // Another MASTER_KEY: the pod's variables, if any, are used instead of failing.
      return null;
    }
  }

  const current = (): CoolifyCredentials | null => {
    const own = saved();
    if (own) return own;
    const env = options.environment;
    return env ? { baseUrl: env.url, token: env.token, source: 'environment' } : null;
  };

  return {
    current,
    save(url, token) {
      // Normalizes and checks the address (http or https only).
      const root = coolifyApiRoot(url);
      const secret = vault.encrypt(token, AAD);
      const stored: Stored = {
        url: root.replace(/\/api\/v1$/, ''),
        ciphertext: secret.ciphertext.toString('base64'),
        iv: secret.iv.toString('base64'),
        authTag: secret.authTag.toString('base64'),
        keyVersion: secret.keyVersion,
      };
      write.run(SETTING, JSON.stringify(stored));
    },
    clear() {
      remove.run(SETTING);
    },
    summary() {
      const now = current();
      return {
        configured: now !== null,
        source: now?.source ?? 'none',
        url: now?.baseUrl ?? null,
        canWrite: now?.source === 'saved',
      };
    },
  };
}
