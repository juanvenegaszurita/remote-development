import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import { LOGIN_CODE_LENGTH, OWNER_USER_ID, type CurrentUser } from '@devpod/shared';
import type { UserStore } from './users.js';

export const CODE_TTL_MS = 10 * 60 * 1000;
/** Wrong tries before a code is thrown away. */
export const MAX_CODE_ATTEMPTS = 5;
/** A new code for the same email no sooner than this: the inbox is not flooded. */
export const RESEND_AFTER_MS = 30 * 1000;

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  send(message: MailMessage): Promise<void>;
}

export interface ResendOptions {
  /** API key of Resend (re_...): a secret, never logged. */
  apiKey: string;
  /** Sender on a domain verified in Resend, e.g. "DevPod <devpod@tudominio.cl>". */
  from: string;
  /** Tests answer it themselves. */
  fetch?: typeof fetch;
}

const RESEND_URL = 'https://api.resend.com/emails';

/** Sends through Resend's HTTP API (POST /emails), not SMTP: hosts that block mail ports are fine. */
export function createResendMailer(options: ResendOptions): Mailer {
  const doFetch = options.fetch ?? fetch;
  return {
    async send(message) {
      const response = await doFetch(RESEND_URL, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${options.apiKey}`,
          'content-type': 'application/json',
          // Resend rejects requests without one (403).
          'user-agent': 'devpod/1.0',
          'idempotency-key': randomUUID(),
        },
        body: JSON.stringify({
          from: options.from,
          to: [message.to],
          subject: message.subject,
          text: message.text,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        // Only the status and Resend's error name: never the key or the code.
        const body: unknown = await response.json().catch(() => null);
        const name =
          typeof body === 'object' &&
          body !== null &&
          'name' in body &&
          typeof body.name === 'string'
            ? ` ${body.name.slice(0, 80)}`
            : '';
        throw new Error(`resend answered ${response.status}${name}`);
      }
    },
  };
}

export interface EmailLoginOptions {
  db: Database;
  users: UserStore;
  mailer: Mailer;
  /** HMAC key of the stored codes (derived from MASTER_KEY). */
  key: Buffer;
  now?: () => number;
  /** A code that could not be sent; the answer to the browser does not change. */
  onError?: (error: unknown) => void;
}

export interface EmailLogin {
  /**
   * Emails a code to an invited person. Same result, and about the same time, whether the email
   * was invited or not: the PWA cannot be used to find out who has access.
   */
  request(email: string): void;
  /** The person, if the code is the one sent to that email and still valid. Used once. */
  verify(email: string, code: string): CurrentUser | null;
}

interface CodeRow {
  code_hash: string;
  attempts: number;
  created_at: string;
  expires_at: string;
}

export function loginCodeMail(code: string): Omit<MailMessage, 'to'> {
  return {
    subject: `Tu código de DevPod: ${code}`,
    text: [
      `Tu código para entrar a DevPod es ${code}.`,
      '',
      'Vence en 10 minutos y sirve una sola vez.',
      'Si no lo pediste, ignora este correo: nadie entra sin el código.',
    ].join('\n'),
  };
}

/** Login with a one-time code sent by email (F11-03), like Jira or Slack. */
export function createEmailLogin(options: EmailLoginOptions): EmailLogin {
  const { db, users, mailer, key } = options;
  const now = options.now ?? Date.now;
  const hash = (email: string, code: string) =>
    createHmac('sha256', key).update(`${email}\0${code}`, 'utf8').digest();
  const q = {
    get: db.prepare<[string], CodeRow>('SELECT * FROM login_codes WHERE email = ?'),
    put: db.prepare<[string, string, string, string]>(
      `INSERT INTO login_codes (email, code_hash, attempts, created_at, expires_at)
       VALUES (?, ?, 0, ?, ?)
       ON CONFLICT (email) DO UPDATE SET code_hash = excluded.code_hash, attempts = 0,
         created_at = excluded.created_at, expires_at = excluded.expires_at`,
    ),
    fail: db.prepare<[string]>('UPDATE login_codes SET attempts = attempts + 1 WHERE email = ?'),
    remove: db.prepare<[string]>('DELETE FROM login_codes WHERE email = ?'),
    purge: db.prepare<[string]>('DELETE FROM login_codes WHERE expires_at <= ?'),
  };

  return {
    request(rawEmail) {
      const email = rawEmail.trim().toLowerCase();
      const at = now();
      q.purge.run(new Date(at).toISOString());
      const user = users.byEmail(email);
      if (!user || user.id === OWNER_USER_ID) return;
      const pending = q.get.get(email);
      if (pending && Date.parse(pending.created_at) > at - RESEND_AFTER_MS) return;
      const code = String(randomInt(0, 10 ** LOGIN_CODE_LENGTH)).padStart(LOGIN_CODE_LENGTH, '0');
      q.put.run(
        email,
        hash(email, code).toString('base64url'),
        new Date(at).toISOString(),
        new Date(at + CODE_TTL_MS).toISOString(),
      );
      // Not awaited: how long the mail server takes would tell who is invited.
      void mailer.send({ to: email, ...loginCodeMail(code) }).catch((error: unknown) => {
        q.remove.run(email);
        options.onError?.(error);
      });
    },

    verify(rawEmail, code) {
      const email = rawEmail.trim().toLowerCase();
      const row = q.get.get(email);
      if (!row) return null;
      if (Date.parse(row.expires_at) <= now() || row.attempts >= MAX_CODE_ATTEMPTS) {
        q.remove.run(email);
        return null;
      }
      const expected = Buffer.from(row.code_hash, 'base64url');
      const given = hash(email, code.trim());
      if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
        if (row.attempts + 1 >= MAX_CODE_ATTEMPTS) q.remove.run(email);
        else q.fail.run(email);
        return null;
      }
      q.remove.run(email);
      const user = users.byEmail(email);
      if (!user || user.id === OWNER_USER_ID) return null;
      users.recordLogin(user.id);
      return user;
    },
  };
}
