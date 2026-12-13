import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  parseMasterKey,
  Vault,
  VaultError,
  type EncryptedSecret,
} from '../src/credentials/vault.js';

const TOKEN = 'github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz';
const key = randomBytes(32);
const vault = new Vault(key);

function flip(buffer: Buffer): Buffer {
  const copy = Buffer.from(buffer);
  copy[0] = (copy[0] ?? 0) ^ 0xff;
  return copy;
}

describe('Vault round trip', () => {
  it('decrypts what it encrypts', () => {
    const secret = vault.encrypt(TOKEN, 'project-1');
    expect(vault.decrypt(secret, 'project-1')).toBe(TOKEN);
  });

  it('handles unicode and empty strings', () => {
    for (const value of ['', 'ñandú 🔑 token']) {
      expect(vault.decrypt(vault.encrypt(value, 'p'), 'p')).toBe(value);
    }
  });

  it('does not leak the plaintext and uses a fresh IV each time', () => {
    const a = vault.encrypt(TOKEN, 'p');
    const b = vault.encrypt(TOKEN, 'p');
    expect(a.ciphertext.toString('utf8')).not.toContain('github_pat');
    expect(a.iv.equals(b.iv)).toBe(false);
    expect(a.ciphertext.equals(b.ciphertext)).toBe(false);
    expect(a.iv).toHaveLength(12);
    expect(a.authTag).toHaveLength(16);
    expect(a.keyVersion).toBe(1);
  });

  it('works with a vault built from the same key', () => {
    const secret = vault.encrypt(TOKEN, 'p');
    expect(new Vault(Buffer.from(key)).decrypt(secret, 'p')).toBe(TOKEN);
  });
});

describe('Vault rejects', () => {
  const secret = vault.encrypt(TOKEN, 'project-1');

  it('a wrong key', () => {
    const other = new Vault(randomBytes(32));
    expect(() => other.decrypt(secret, 'project-1')).toThrow(VaultError);
  });

  it('a secret moved to another project', () => {
    expect(() => vault.decrypt(secret, 'project-2')).toThrow(VaultError);
  });

  it.each<[string, (s: EncryptedSecret) => EncryptedSecret]>([
    ['tampered ciphertext', (s) => ({ ...s, ciphertext: flip(s.ciphertext) })],
    ['tampered auth tag', (s) => ({ ...s, authTag: flip(s.authTag) })],
    ['tampered iv', (s) => ({ ...s, iv: flip(s.iv) })],
    ['truncated auth tag', (s) => ({ ...s, authTag: s.authTag.subarray(0, 8) })],
    ['another key version', (s) => ({ ...s, keyVersion: 2 })],
  ])('%s', (_name, mutate) => {
    expect(() => vault.decrypt(mutate(secret), 'project-1')).toThrow(VaultError);
  });

  it('an empty context', () => {
    expect(() => vault.encrypt(TOKEN, '')).toThrow(VaultError);
  });

  it('keys that are not 32 bytes', () => {
    expect(() => new Vault(randomBytes(16))).toThrow(VaultError);
  });

  it('error messages without secret material', () => {
    try {
      new Vault(randomBytes(32)).decrypt(secret, 'project-1');
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain(TOKEN);
      expect(String(error)).not.toContain(key.toString('hex'));
    }
  });
});

describe('Vault does not expose the key', () => {
  it('in inspect, JSON or enumerable fields', () => {
    const hex = key.toString('hex');
    const shown = [
      inspect(vault, { depth: 5, showHidden: true }),
      JSON.stringify(vault),
      JSON.stringify(Object.entries(vault)),
    ];
    for (const text of shown) {
      expect(text).not.toContain(hex);
      expect(text).not.toMatch(/Buffer|<Buffer/);
    }
  });
});

describe('parseMasterKey', () => {
  const raw = randomBytes(32);

  it('accepts base64 and hex', () => {
    expect(parseMasterKey(raw.toString('base64')).equals(raw)).toBe(true);
    expect(parseMasterKey(` ${raw.toString('hex')}\n`).equals(raw)).toBe(true);
  });

  it.each([
    ['missing', undefined],
    ['empty', '  '],
    ['too short', randomBytes(16).toString('base64')],
    ['too long', randomBytes(48).toString('base64')],
    ['a plain password', 'correct horse battery staple'],
  ])('rejects %s', (_name, value) => {
    expect(() => parseMasterKey(value)).toThrow(VaultError);
  });

  it('builds a vault from the environment', () => {
    const fromEnv = Vault.fromEnv({ MASTER_KEY: raw.toString('base64') });
    const secret = fromEnv.encrypt(TOKEN, 'p');
    expect(new Vault(raw).decrypt(secret, 'p')).toBe(TOKEN);
    expect(() => Vault.fromEnv({})).toThrow(/MASTER_KEY is not set/);
  });
});
