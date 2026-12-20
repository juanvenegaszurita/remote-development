import { spawn, spawnSync } from 'node:child_process';
import type { Database } from 'better-sqlite3';
import type { CursorKeySource } from '@devpod/shared';
import { CURSOR_KEY_ENV, cursorEnv } from '../agent/cursorRunner.js';
import type { EncryptedSecret, Vault } from '../credentials/vault.js';
import { redact } from '../git/exec.js';

const SETTING = 'cursor_api_key';
/** Authenticated data: the ciphertext does not decrypt as any other secret. */
const AAD = 'cursor_api_key';

interface Stored {
  ciphertext: string;
  iv: string;
  authTag: string;
  keyVersion: number;
}

export interface CursorAuth {
  /** At startup: the key saved from the app replaces the variable's in `env`. */
  load(): void;
  /** Keeps a new key (encrypted) and uses it from the next turn on. */
  save(key: string): void;
  /** Forgets the saved key and goes back to the variable of the pod, if it has one. */
  clear(): void;
  info(): { source: CursorKeySource };
  /** An admin signed in with the account (F23): no API key is needed. */
  signedIn(): boolean;
  markSignedIn(): void;
  markSignedOut(): void;
  /** There is a way to run a turn: a key (saved or from the variable) or the account's sign-in. */
  configured(): boolean;
}

/**
 * The Cursor API key of the pod (F22), the counterpart of the Claude token (F19). A key saved
 * from the app wins over the CURSOR_API_KEY variable; it is kept encrypted with MASTER_KEY and
 * applied by writing it into `env`, which the Cursor runner reads at the start of each turn.
 */
export function createCursorAuth(options: {
  db: Database;
  vault: Vault;
  /** The process environment the runner reads. */
  env: NodeJS.ProcessEnv;
}): CursorAuth {
  const { db, vault, env } = options;
  const fromEnvironment = env[CURSOR_KEY_ENV];
  const read = db.prepare<[string], { value: string }>(
    'SELECT value FROM app_settings WHERE key = ?',
  );
  const write = db.prepare<[string, string]>(
    `INSERT INTO app_settings (key, value) VALUES (?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  );
  const remove = db.prepare<[string]>('DELETE FROM app_settings WHERE key = ?');
  const LOGIN_SETTING = 'cursor_login';

  /** The saved key, or null if there is none or it cannot be read (another MASTER_KEY). */
  function saved(): string | null {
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
      return vault.decrypt(secret, AAD);
    } catch {
      return null;
    }
  }

  function apply(key: string | undefined): void {
    // Assigning undefined to process.env would store the text "undefined".
    if (key === undefined) Reflect.deleteProperty(env, CURSOR_KEY_ENV);
    else env[CURSOR_KEY_ENV] = key;
  }

  return {
    load() {
      const key = saved();
      if (key) apply(key);
    },
    save(key) {
      if (/\s/.test(key) || key.length < 10) throw new Error('that is not a Cursor API key');
      const secret = vault.encrypt(key, AAD);
      const stored: Stored = {
        ciphertext: secret.ciphertext.toString('base64'),
        iv: secret.iv.toString('base64'),
        authTag: secret.authTag.toString('base64'),
        keyVersion: secret.keyVersion,
      };
      write.run(SETTING, JSON.stringify(stored));
      apply(key);
    },
    clear() {
      remove.run(SETTING);
      apply(fromEnvironment);
    },
    info() {
      if (saved() !== null) return { source: 'saved' };
      return { source: fromEnvironment ? 'environment' : 'none' };
    },
    // The sign-in itself is a file Cursor keeps under ~/.cursor; this only remembers that it
    // ended well, so a CLI whose `status` we could not read does not hide the provider.
    signedIn: () => read.get(LOGIN_SETTING) !== undefined,
    markSignedIn: () => write.run(LOGIN_SETTING, new Date().toISOString()),
    markSignedOut: () => remove.run(LOGIN_SETTING),
    configured() {
      return this.info().source !== 'none' || this.signedIn();
    },
  };
}

/** Whether `cursor-agent` is in the pod; asked now and then, not at every request. */
export function createCursorInstalledCheck(command: string, ttlMs = 60_000): () => boolean {
  let at = 0;
  let value = false;
  return () => {
    const now = Date.now();
    if (now - at < ttlMs) return value;
    const result = spawnSync(command, ['--version'], { timeout: 10_000, stdio: 'ignore' });
    const error = result.error as NodeJS.ErrnoException | undefined;
    // Any answer, even an error exit, means the program is there; only "not found" is a no.
    value = !(error && error.code === 'ENOENT');
    at = now;
    return value;
  };
}

/**
 * Tries the key with `cursor-agent status`, on its own, with a minimal environment. It is only
 * a hint for the person: the CLI could not be checked when this was written, so a doubtful
 * answer is "failed" with the key still saved, never a reason to refuse it.
 */
export function checkCursorKey(
  command: string,
  key: string,
  env: NodeJS.ProcessEnv = process.env,
  timeoutMs = 15_000,
): Promise<'ok' | 'failed' | 'unavailable'> {
  return new Promise((resolve) => {
    const child = spawn(command, ['status'], {
      env: { ...cursorEnv(env), [CURSOR_KEY_ENV]: key },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: timeoutMs,
    });
    let output = '';
    const keep = (chunk: Buffer) => {
      output = (output + chunk.toString('utf8')).slice(-2000);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', (error: NodeJS.ErrnoException) => {
      resolve(error.code === 'ENOENT' ? 'unavailable' : 'failed');
    });
    child.on('close', (code) => {
      const text = redact(output, [key]);
      resolve(
        code === 0 && !/not (logged in|authenticated)|unauthori[sz]ed|invalid/i.test(text)
          ? 'ok'
          : 'failed',
      );
    });
  });
}
