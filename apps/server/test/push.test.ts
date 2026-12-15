import { randomBytes } from 'node:crypto';
import BetterSqlite3 from 'better-sqlite3';
import { pushPayloadSchema } from '@devpod/shared';
import { generateRequestDetails, WebPushError } from 'web-push';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { Vault } from '../src/credentials/vault.js';
import type { Database } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import { turnNotice } from '../src/push/notices.js';
import {
  createPushService,
  isPushEndpoint,
  type PushSender,
  type PushService,
} from '../src/push/service.js';
import type { ProjectService } from '../src/projects/service.js';
import { openAccess } from './helpers/auth.js';

const vault = new Vault(randomBytes(32));
// A real P-256 public key and auth secret, as a browser sends them.
const KEYS = {
  p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM',
  auth: 'tBHItJI5svbpez7KI4CCXg',
};
const FCM = 'https://fcm.googleapis.com/fcm/send/abc123';
const APPLE = 'https://web.push.apple.com/QGuQyavXutnMH';

let db: Database;
let sent: { endpoint: string; payload: string; subject: string; publicKey: string }[];
let answer: (endpoint: string) => Promise<number>;
let errors: unknown[];

const sender: PushSender = async (subscription, payload, vapid) => {
  sent.push({ endpoint: subscription.endpoint, payload, ...vapid });
  return answer(subscription.endpoint);
};

const service = (): PushService =>
  createPushService({
    db,
    vault,
    subject: 'mailto:yo@example.com',
    send: sender,
    onError: (e) => errors.push(e),
  });

beforeEach(() => {
  db = new BetterSqlite3(':memory:');
  migrate(db);
  sent = [];
  errors = [];
  answer = async () => 201;
});
afterEach(() => db.close());

describe('push endpoints', () => {
  it.each([
    [FCM, true],
    [APPLE, true],
    ['https://updates.push.services.mozilla.com/wpush/v2/x', true],
    ['https://wns2-par02p.notify.windows.com/w/?token=x', true],
    ['http://fcm.googleapis.com/fcm/send/x', false],
    ['https://fcm.googleapis.com.evil.com/x', false],
    ['https://evilfcm.googleapis.com.example/x', false],
    ['https://user:pw@fcm.googleapis.com/x', false],
    ['https://fcm.googleapis.com:8443/x', false],
    ['https://169.254.169.254/latest', false],
    ['https://localhost/x', false],
    ['no es url', false],
  ])('%s → %s', (endpoint, ok) => {
    expect(isPushEndpoint(endpoint)).toBe(ok);
  });
});

describe('push service', () => {
  it('keeps one VAPID key pair, the private key encrypted', () => {
    const first = service().publicKey();
    expect(service().publicKey()).toBe(first);
    const stored = (
      db.prepare("SELECT value FROM app_settings WHERE key = 'vapid'").get() as {
        value: string;
      }
    ).value;
    expect(stored).toContain(first);
    expect(JSON.parse(stored)).not.toHaveProperty('privateKey');
  });

  it('sends to every subscription and forgets the ones the push service dropped', async () => {
    const push = service();
    push.subscribe({ endpoint: FCM, keys: KEYS }, 'owner');
    push.subscribe({ endpoint: APPLE, keys: KEYS }, 'owner');
    push.subscribe({ endpoint: FCM, keys: KEYS }, 'owner'); // same browser again
    expect(push.count()).toBe(2);
    answer = async (endpoint) => {
      if (endpoint === APPLE) throw new WebPushError('gone', 410, {}, '', endpoint);
      return 201;
    };
    const notice = turnNotice('p1', 'Tienda', 'completed');
    await push.notify(notice);
    expect(sent.map((s) => s.endpoint).sort()).toEqual([FCM, APPLE].sort());
    expect(pushPayloadSchema.parse(JSON.parse(sent[0]?.payload ?? ''))).toEqual(notice);
    expect(sent[0]).toMatchObject({
      subject: 'mailto:yo@example.com',
      publicKey: push.publicKey(),
    });
    expect(push.count()).toBe(1);

    answer = async () => {
      throw new WebPushError('boom', 500, {}, '', FCM);
    };
    await push.notify(notice);
    expect(push.count()).toBe(1);
    expect(errors).toHaveLength(1);
  });

  it('refuses subscriptions to unknown hosts or with bad keys', () => {
    const push = service();
    expect(() =>
      push.subscribe({ endpoint: 'https://example.com/x', keys: KEYS }, 'owner'),
    ).toThrow(/known push service/);
    expect(() =>
      push.subscribe({ endpoint: FCM, keys: { p256dh: 'x', auth: 'y' } }, 'owner'),
    ).toThrow(/invalid/);
    expect(() =>
      push.subscribe({ endpoint: 'http://fcm.googleapis.com/x', keys: KEYS }, 'owner'),
    ).toThrow();
    expect(push.count()).toBe(0);
  });

  it('sends only to the browsers of the people given, and each one removes only its own', async () => {
    db.prepare(
      "INSERT INTO users (id, email, role) VALUES ('ana', 'ana@example.com', 'member')",
    ).run();
    const push = service();
    push.subscribe({ endpoint: FCM, keys: KEYS }, 'owner');
    push.subscribe({ endpoint: APPLE, keys: KEYS }, 'ana');
    answer = async () => 201;
    await push.notify(turnNotice('p1', 'Tienda', 'completed'), ['ana']);
    expect(sent.map((s) => s.endpoint)).toEqual([APPLE]);
    push.unsubscribe(FCM, 'ana');
    expect(push.count()).toBe(2);
    // The same browser, now logged in as Ana, becomes hers.
    push.subscribe({ endpoint: FCM, keys: KEYS }, 'ana');
    sent.length = 0;
    await push.notify(turnNotice('p1', 'Tienda', 'completed'), ['owner']);
    expect(sent).toHaveLength(0);
  });

  it('the real library encrypts for the subscription with the stored VAPID pair', () => {
    expect(db.prepare("SELECT value FROM app_settings WHERE key = 'vapid'").get()).toBeUndefined();
    const publicKey = service().publicKey(); // made on first use
    const stored = JSON.parse(
      (db.prepare("SELECT value FROM app_settings WHERE key = 'vapid'").get() as { value: string })
        .value,
    ) as { ciphertext: string; iv: string; authTag: string; keyVersion: number };
    const privateKey = vault.decrypt(
      {
        ciphertext: Buffer.from(stored.ciphertext, 'base64'),
        iv: Buffer.from(stored.iv, 'base64'),
        authTag: Buffer.from(stored.authTag, 'base64'),
        keyVersion: stored.keyVersion,
      },
      'push:vapid',
    );
    const details = generateRequestDetails({ endpoint: FCM, keys: KEYS }, '{"a":1}', {
      vapidDetails: { subject: 'mailto:yo@example.com', publicKey, privateKey },
    });
    expect(details.endpoint).toBe(FCM);
    expect(details.headers['Content-Encoding']).toBe('aes128gcm');
    expect(String(details.headers['Authorization'])).toMatch(/^vapid t=.+, k=/);
    expect(details.body).toBeInstanceOf(Buffer);
  });
});

describe('push routes', () => {
  const projects = {} as ProjectService;

  it('key, subscribe, test and unsubscribe', async () => {
    const push = service();
    const app = buildApp({ auth: openAccess, projects, push });
    const key = await app.inject({ method: 'GET', url: '/api/push/key' });
    expect(key.json()).toEqual({ publicKey: push.publicKey() });
    const bad = await app.inject({
      method: 'POST',
      url: '/api/push/subscriptions',
      payload: { endpoint: 'https://evil.example/x', keys: KEYS },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ error: 'unknown_push_service' });
    const ok = await app.inject({
      method: 'POST',
      url: '/api/push/subscriptions',
      payload: { endpoint: FCM, keys: KEYS, expirationTime: null },
    });
    expect(ok.statusCode).toBe(204);
    expect(
      (await app.inject({ method: 'POST', url: '/api/push/test', payload: {} })).statusCode,
    ).toBe(204);
    expect(sent).toHaveLength(1);
    const del = await app.inject({
      method: 'DELETE',
      url: '/api/push/subscriptions',
      payload: { endpoint: FCM },
    });
    expect(del.statusCode).toBe(204);
    expect(push.count()).toBe(0);
  });
});

describe('turn notices', () => {
  it('say only the project and how the turn ended', () => {
    expect(turnNotice('p 1', 'Tienda', 'failed')).toEqual({
      title: 'Tienda',
      body: 'El turno falló. Abre el chat para ver el motivo.',
      url: '#/p/p%201/chat',
      tag: 'turn-p 1',
    });
  });

  it('PUSH_SUBJECT must be mailto: or https:', () => {
    const base = { MASTER_KEY: randomBytes(32).toString('base64'), APP_PASSWORD: 'x'.repeat(12) };
    expect(loadConfig(base).pushSubject).toBe('mailto:devpod@example.com');
    expect(loadConfig({ ...base, PUSH_SUBJECT: 'https://dev.example.com' }).pushSubject).toBe(
      'https://dev.example.com',
    );
    expect(() => loadConfig({ ...base, PUSH_SUBJECT: 'yo' })).toThrow(/PUSH_SUBJECT/);
  });
});
