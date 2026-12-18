import type { Database } from 'better-sqlite3';
import type { ClaudeTokenSource } from '@devpod/shared';
import type { EncryptedSecret, Vault } from '../credentials/vault.js';

export const TOKEN_ENV = 'CLAUDE_CODE_OAUTH_TOKEN';

const SETTING = 'claude_oauth_token';
/** Authenticated data: the same ciphertext does not decrypt as any other secret. */
const AAD = 'claude_oauth_token';
/** `claude setup-token` gives a token valid for one year. */
const LIFETIME_DAYS = 365;

/** What `claude setup-token` prints: sk-ant-oat01-... */
export const OAUTH_TOKEN = /^sk-ant-oat\d{2}-[A-Za-z0-9_-]{20,}$/;

interface Stored {
  ciphertext: string;
  iv: string;
  authTag: string;
  keyVersion: number;
  expiresAt: string;
}

export interface ClaudeAuthInfo {
  source: ClaudeTokenSource;
  /** YYYY-MM-DD, or undefined when it is not known. */
  expiresAt: string | undefined;
}

export interface ClaudeAuth {
  /** At startup: the token saved by a sign-in in the app replaces the variable's in `env`. */
  load(): void;
  /** Keeps a new token (encrypted) and uses it from the next turn on. */
  save(token: string): { expiresAt: string };
  /** Forgets the saved token and goes back to the variable of the pod, if it has one. */
  clear(): void;
  info(): ClaudeAuthInfo;
}

const day = (date: Date) => date.toISOString().slice(0, 10);

/**
 * The subscription token of the pod (F19). A sign-in from the app saves it here; until then
 * (or after `clear`) the CLAUDE_CODE_OAUTH_TOKEN variable of the pod is used. The saved one
 * wins because it is the later decision of a person. The token is applied by writing it into
 * `env`, which the runner reads at the start of each turn (always through the env allowlist).
 */
export function createClaudeAuth(options: {
  db: Database;
  vault: Vault;
  /** The process environment the runner reads. */
  env: NodeJS.ProcessEnv;
  /** CLAUDE_TOKEN_EXPIRES_AT: when the variable's token expires. */
  environmentExpiresAt?: string | undefined;
  now?: () => Date;
}): ClaudeAuth {
  const { db, vault, env } = options;
  const now = options.now ?? (() => new Date());
  const fromEnvironment = env[TOKEN_ENV];
  const read = db.prepare<[string], { value: string }>(
    'SELECT value FROM app_settings WHERE key = ?',
  );
  const write = db.prepare<[string, string]>(
    `INSERT INTO app_settings (key, value) VALUES (?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  );
  const remove = db.prepare<[string]>('DELETE FROM app_settings WHERE key = ?');

  /** The saved token, or null if there is none or it cannot be read (another MASTER_KEY). */
  function saved(): { token: string; expiresAt: string } | null {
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
      return { token: vault.decrypt(secret, AAD), expiresAt: stored.expiresAt };
    } catch {
      return null;
    }
  }

  function apply(token: string | undefined): void {
    // Assigning undefined to process.env would store the text "undefined".
    if (token === undefined) Reflect.deleteProperty(env, TOKEN_ENV);
    else env[TOKEN_ENV] = token;
  }

  return {
    load() {
      const current = saved();
      if (current) apply(current.token);
    },
    save(token) {
      if (!OAUTH_TOKEN.test(token)) throw new Error('that is not a Claude OAuth token');
      const secret = vault.encrypt(token, AAD);
      const expiresAt = day(new Date(now().getTime() + LIFETIME_DAYS * 24 * 60 * 60 * 1000));
      const stored: Stored = {
        ciphertext: secret.ciphertext.toString('base64'),
        iv: secret.iv.toString('base64'),
        authTag: secret.authTag.toString('base64'),
        keyVersion: secret.keyVersion,
        expiresAt,
      };
      write.run(SETTING, JSON.stringify(stored));
      apply(token);
      return { expiresAt };
    },
    clear() {
      remove.run(SETTING);
      apply(fromEnvironment);
    },
    info() {
      const current = saved();
      if (current) return { source: 'login', expiresAt: current.expiresAt };
      if (fromEnvironment)
        return { source: 'environment', expiresAt: options.environmentExpiresAt };
      return { source: 'none', expiresAt: undefined };
    },
  };
}
