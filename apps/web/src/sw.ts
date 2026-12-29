/// <reference lib="webworker" />
// Service worker: makes the PWA installable and lets it open without a connection.
// - Navigations (index.html): network first, the cached copy when offline.
// - /assets/* (hashed, immutable): cache first.
// - /api and the WebSocket: never cached, never touched.
// A module, so this `self` shadows the generic worker global with the service worker type.
export {};
declare const self: ServiceWorkerGlobalScope;

declare const __WEB_VERSION__: string | undefined;
// Each version of the PWA has its own caches, and the previous ones are dropped (F37).
const VERSION = typeof __WEB_VERSION__ === 'string' ? __WEB_VERSION__ : 'v1';
const SHELL_CACHE = `devpod-shell-${VERSION}`;
const ASSET_CACHE = `devpod-assets-${VERSION}`;
const SHELL = ['/', '/manifest.webmanifest', '/favicon.svg', '/icons/icon-192.png'];
/** Old hashed bundles are dropped beyond this many entries. */
const MAX_ASSETS = 60;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (key) => key.startsWith('devpod-') && key !== SHELL_CACHE && key !== ASSET_CACHE,
            )
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

async function trim(cache: Cache): Promise<void> {
  const keys = await cache.keys();
  await Promise.all(
    keys.slice(0, Math.max(0, keys.length - MAX_ASSETS)).map((k) => cache.delete(k)),
  );
}

async function networkFirst(request: Request): Promise<Response> {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) await cache.put('/', response.clone());
    return response;
  } catch {
    return (await cache.match('/')) ?? Response.error();
  }
}

async function cacheFirst(request: Request): Promise<Response> {
  const cache = await caches.open(ASSET_CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok) {
    await cache.put(request, response.clone());
    void trim(cache);
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (request.mode === 'navigate') {
    // Navigation lives in the hash, so every page is "/".
    event.respondWith(networkFirst(request));
  } else if (url.pathname.startsWith('/assets/') || url.pathname === '/theme-init.js') {
    event.respondWith(cacheFirst(request));
  }
});

// Push notices (F4-03). The payload is { title, body, url: '#/...', tag }; anything else is
// shown as a generic notice. Nothing from the payload is ever run or fetched.
interface Notice {
  title: string;
  body: string;
  url: string;
  tag: string;
}

function readNotice(data: PushMessageData | null): Notice {
  const fallback: Notice = { title: 'DevPod', body: 'Hay novedades.', url: '#/', tag: 'devpod' };
  if (!data) return fallback;
  try {
    const raw = data.json() as Partial<Record<keyof Notice, unknown>>;
    const text = (value: unknown, max: number) =>
      typeof value === 'string' ? value.slice(0, max) : null;
    const url = text(raw.url, 300);
    return {
      title: text(raw.title, 100) ?? fallback.title,
      body: text(raw.body, 300) ?? fallback.body,
      // Only a route of this app.
      url: url !== null && url.startsWith('#/') ? url : '#/',
      tag: text(raw.tag, 100) ?? fallback.tag,
    };
  } catch {
    return fallback;
  }
}

self.addEventListener('push', (event) => {
  const notice = readNotice(event.data);
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      // The app is on screen: the chat already shows it.
      if (windows.some((w) => w.visibilityState === 'visible' && w.focused)) return;
      return self.registration.showNotification(notice.title, {
        body: notice.body,
        tag: notice.tag,
        icon: '/icons/icon-192.png',
        badge: '/icons/icon-192.png',
        data: { url: notice.url },
      });
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data as { url?: unknown } | null;
  const hash = typeof data?.url === 'string' && data.url.startsWith('#/') ? data.url : '#/';
  const target = new URL(`/${hash}`, self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (windows) => {
      const open = windows[0];
      if (open) {
        await open.focus();
        await open.navigate(target).catch(() => undefined);
        return;
      }
      await self.clients.openWindow(target);
    }),
  );
});
