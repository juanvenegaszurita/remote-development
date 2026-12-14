import { useCallback, useEffect, useState } from 'react';
import { pushKeySchema } from '@devpod/shared';
import { z } from 'zod';
import { api } from '../api.js';

export type PushState =
  | 'loading'
  /** No Web Push here: an iPhone browser tab (it works from the home screen) or dev mode. */
  | 'unsupported'
  | 'denied'
  | 'off'
  | 'on';

/** The server's VAPID public key (base64url) as the bytes PushManager wants. */
export function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = base64url.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

async function registration(): Promise<ServiceWorkerRegistration | undefined> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return undefined;
  return navigator.serviceWorker.getRegistration();
}

/** Push notices of this browser: whether they are on, and turning them on or off. */
export function usePush() {
  const [state, setState] = useState<PushState>('loading');

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const reg = await registration().catch(() => undefined);
      if (cancelled) return;
      if (!reg || !('Notification' in window)) return setState('unsupported');
      if (Notification.permission === 'denied') return setState('denied');
      const subscription = await reg.pushManager.getSubscription().catch(() => null);
      if (!cancelled) setState(subscription ? 'on' : 'off');
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const enable = useCallback(async () => {
    const reg = await registration();
    if (!reg) throw new Error('Este navegador no recibe notificaciones.');
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      setState(permission === 'denied' ? 'denied' : 'off');
      return;
    }
    const { publicKey } = await api('/api/push/key', pushKeySchema);
    const subscription = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: keyBytes(publicKey),
    });
    await api('/api/push/subscriptions', z.unknown(), {
      method: 'POST',
      body: subscription.toJSON(),
    });
    setState('on');
  }, []);

  const disable = useCallback(async () => {
    const reg = await registration();
    const subscription = await reg?.pushManager.getSubscription();
    if (subscription) {
      await api('/api/push/subscriptions', z.unknown(), {
        method: 'DELETE',
        body: { endpoint: subscription.endpoint },
      }).catch(() => undefined);
      await subscription.unsubscribe();
    }
    setState('off');
  }, []);

  const test = useCallback(
    () => api('/api/push/test', z.unknown(), { method: 'POST', body: {} }),
    [],
  );

  return { state, enable, disable, test };
}
