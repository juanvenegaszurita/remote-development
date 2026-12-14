import type { Database } from 'better-sqlite3';
import {
  pushSubscriptionInputSchema,
  type PushPayload,
  type PushSubscriptionInput,
} from '@devpod/shared';
import { generateVAPIDKeys, sendNotification, WebPushError } from 'web-push';
import type { Vault } from '../credentials/vault.js';

export class PushError extends Error {
  override name = 'PushError';
  constructor(
    readonly code: 'invalid_subscription' | 'unknown_push_service' | 'too_many_subscriptions',
    message: string,
  ) {
    super(message);
  }
}

/**
 * Push services of the browsers that support Web Push. The server POSTs to the endpoint a
 * browser gives it: only these hosts, so a subscription cannot point it at anything else.
 */
const PUSH_HOSTS = [
  'fcm.googleapis.com', // Chrome, Edge, Android
  'push.services.mozilla.com', // Firefox
  'push.apple.com', // Safari and iOS home-screen apps
  'notify.windows.com', // legacy Edge
];

export function isPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.port !== '') {
    return false;
  }
  const host = url.hostname.toLowerCase();
  return PUSH_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

/** Sends one push; injected in tests. Resolves with the push service's HTTP status. */
export type PushSender = (
  subscription: PushSubscriptionInput,
  payload: string,
  vapid: { subject: string; publicKey: string; privateKey: string },
) => Promise<number>;

const webPushSender: PushSender = async (subscription, payload, vapid) => {
  const result = await sendNotification(subscription, payload, {
    vapidDetails: vapid,
    TTL: 60 * 60,
    urgency: 'normal',
    timeout: 10_000,
  });
  return result.statusCode;
};

export interface PushService {
  publicKey(): string;
  subscribe(input: unknown): void;
  unsubscribe(endpoint: string): void;
  /** Sends to every subscribed browser; drops the ones the push service says are gone. */
  notify(payload: PushPayload): Promise<void>;
  count(): number;
}

export interface PushServiceDeps {
  db: Database;
  vault: Vault;
  subject: string;
  send?: PushSender;
  onError?: (error: unknown) => void;
}

const MAX_SUBSCRIPTIONS = 20;
const VAPID_KEY = 'vapid';
const VAPID_CONTEXT = 'push:vapid';

interface StoredVapid {
  publicKey: string;
  ciphertext: string;
  iv: string;
  authTag: string;
  keyVersion: number;
}

export function createPushService(deps: PushServiceDeps): PushService {
  const { db, vault, subject } = deps;
  const send = deps.send ?? webPushSender;
  const q = {
    setting: db.prepare<[string], { value: string }>(
      'SELECT value FROM app_settings WHERE key = ?',
    ),
    saveSetting: db.prepare<[string, string]>(
      'INSERT OR IGNORE INTO app_settings (key, value) VALUES (?, ?)',
    ),
    all: db.prepare<[], { endpoint: string; p256dh: string; auth: string }>(
      'SELECT endpoint, p256dh, auth FROM push_subscriptions ORDER BY created_at',
    ),
    count: db.prepare<[], { n: number }>('SELECT COUNT(*) AS n FROM push_subscriptions'),
    upsert: db.prepare<[string, string, string]>(
      `INSERT INTO push_subscriptions (endpoint, p256dh, auth) VALUES (?, ?, ?)
       ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth`,
    ),
    remove: db.prepare<[string]>('DELETE FROM push_subscriptions WHERE endpoint = ?'),
  };

  /** The key pair is made once and kept: browsers subscribed with its public key. */
  function vapid(): { publicKey: string; privateKey: string } {
    let row = q.setting.get(VAPID_KEY);
    if (!row) {
      const keys = generateVAPIDKeys();
      const secret = vault.encrypt(keys.privateKey, VAPID_CONTEXT);
      const stored: StoredVapid = {
        publicKey: keys.publicKey,
        ciphertext: secret.ciphertext.toString('base64'),
        iv: secret.iv.toString('base64'),
        authTag: secret.authTag.toString('base64'),
        keyVersion: secret.keyVersion,
      };
      q.saveSetting.run(VAPID_KEY, JSON.stringify(stored));
      row = q.setting.get(VAPID_KEY);
      if (!row) throw new Error('could not store the VAPID keys');
    }
    const stored = JSON.parse(row.value) as StoredVapid;
    const privateKey = vault.decrypt(
      {
        ciphertext: Buffer.from(stored.ciphertext, 'base64'),
        iv: Buffer.from(stored.iv, 'base64'),
        authTag: Buffer.from(stored.authTag, 'base64'),
        keyVersion: stored.keyVersion,
      },
      VAPID_CONTEXT,
    );
    return { publicKey: stored.publicKey, privateKey };
  }

  return {
    publicKey: () => vapid().publicKey,

    subscribe(input) {
      const parsed = pushSubscriptionInputSchema.safeParse(input);
      if (!parsed.success) throw new PushError('invalid_subscription', 'invalid subscription');
      const { endpoint, keys } = parsed.data;
      if (!isPushEndpoint(endpoint)) {
        throw new PushError('unknown_push_service', 'not a known push service');
      }
      const known = q.all.all().some((s) => s.endpoint === endpoint);
      if (!known && (q.count.get()?.n ?? 0) >= MAX_SUBSCRIPTIONS) {
        throw new PushError('too_many_subscriptions', 'too many subscriptions');
      }
      q.upsert.run(endpoint, keys.p256dh, keys.auth);
    },

    unsubscribe(endpoint) {
      q.remove.run(endpoint);
    },

    count: () => q.count.get()?.n ?? 0,

    async notify(payload) {
      const subscriptions = q.all.all();
      if (subscriptions.length === 0) return;
      const keys = vapid();
      const body = JSON.stringify(payload);
      await Promise.all(
        subscriptions.map(async (s) => {
          try {
            await send({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, {
              subject,
              ...keys,
            });
          } catch (error) {
            const status = error instanceof WebPushError ? error.statusCode : undefined;
            // 404 / 410: the browser dropped the subscription (or the app was uninstalled).
            if (status === 404 || status === 410) q.remove.run(s.endpoint);
            else deps.onError?.(error);
          }
        }),
      );
    },
  };
}
