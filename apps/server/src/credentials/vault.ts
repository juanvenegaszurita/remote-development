import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** Matches the columns of the `credentials` table. */
export interface EncryptedSecret {
  ciphertext: Buffer;
  iv: Buffer;
  authTag: Buffer;
  keyVersion: number;
}

/** Errors never carry plaintext, key material or ciphertext. */
export class VaultError extends Error {
  override name = 'VaultError';
}

/**
 * Parses MASTER_KEY: 32 random bytes encoded as base64 (e.g. `openssl rand -base64 32`)
 * or as 64 hex characters.
 */
export function parseMasterKey(value: string | undefined): Buffer {
  const raw = value?.trim() ?? '';
  if (raw === '') throw new VaultError('MASTER_KEY is not set');

  let key: Buffer;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    key = Buffer.from(raw, 'hex');
  } else if (/^[A-Za-z0-9+/]{43}=?$/.test(raw)) {
    key = Buffer.from(raw, 'base64');
  } else {
    throw new VaultError('MASTER_KEY must be 32 bytes encoded as base64 or hex');
  }
  if (key.length !== KEY_BYTES) {
    throw new VaultError('MASTER_KEY must be 32 bytes encoded as base64 or hex');
  }
  return key;
}

/**
 * AES-256-GCM encryption of per-project secrets (GitHub tokens).
 * `context` (the project id) is bound as additional authenticated data, so a ciphertext
 * copied to another project fails to decrypt.
 */
export class Vault {
  // ES private field: not shown by util.inspect / console.log and not serialized.
  readonly #key: Buffer;
  readonly keyVersion: number;

  constructor(masterKey: Buffer, keyVersion = 1) {
    if (masterKey.length !== KEY_BYTES) {
      throw new VaultError('master key must be 32 bytes');
    }
    this.#key = Buffer.from(masterKey);
    this.keyVersion = keyVersion;
  }

  static fromEnv(env: NodeJS.ProcessEnv = process.env): Vault {
    return new Vault(parseMasterKey(env['MASTER_KEY']));
  }

  encrypt(plaintext: string, context: string): EncryptedSecret {
    assertContext(context);
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.#key, iv, { authTagLength: TAG_BYTES });
    cipher.setAAD(Buffer.from(context, 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return { ciphertext, iv, authTag: cipher.getAuthTag(), keyVersion: this.keyVersion };
  }

  decrypt(secret: EncryptedSecret, context: string): string {
    assertContext(context);
    if (secret.keyVersion !== this.keyVersion) {
      throw new VaultError(`secret was encrypted with key version ${secret.keyVersion}`);
    }
    if (secret.iv.length !== IV_BYTES || secret.authTag.length !== TAG_BYTES) {
      throw new VaultError('malformed secret');
    }
    try {
      const decipher = createDecipheriv(ALGORITHM, this.#key, secret.iv, {
        authTagLength: TAG_BYTES,
      });
      decipher.setAAD(Buffer.from(context, 'utf8'));
      decipher.setAuthTag(secret.authTag);
      return Buffer.concat([decipher.update(secret.ciphertext), decipher.final()]).toString('utf8');
    } catch {
      // Wrong key, wrong context or tampered data: GCM cannot tell them apart.
      throw new VaultError('cannot decrypt secret');
    }
  }

  toJSON(): { keyVersion: number } {
    return { keyVersion: this.keyVersion };
  }
}

function assertContext(context: string): void {
  if (context.length === 0) throw new VaultError('encryption context is required');
}
