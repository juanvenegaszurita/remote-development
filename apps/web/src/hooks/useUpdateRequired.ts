import { useEffect, useState } from 'react';
import { onOutdated } from '../updateEvents.js';
import { DEV_VERSION, WEB_VERSION } from '../version.js';

/** How often a visible app asks which version is being served. */
export const VERSION_POLL_MS = 60_000;

/** The version of the PWA the server serves now, or null if it could not be known. */
export async function fetchServedVersion(): Promise<string | null> {
  try {
    const response = await fetch('/api/version', { cache: 'no-store', credentials: 'same-origin' });
    if (!response.ok) return null;
    const body: unknown = await response.json();
    const web = typeof body === 'object' && body !== null ? (body as { web?: unknown }).web : null;
    return typeof web === 'string' ? web : null;
  } catch {
    // Offline, or a server that does not have the route yet: there is nothing to compare.
    return null;
  }
}

/**
 * Different, not newer: a rollback of the deploy also has to bring the browsers back (F37).
 * A build with no version ("dev") on either side has nothing to compare.
 */
export function isOutdated(current: string, served: string | null): boolean {
  return served !== null && served !== DEV_VERSION && current !== DEV_VERSION && served !== current;
}

/**
 * Whether this PWA must be replaced by the one the server serves now (F37). It asks when the app
 * opens, when it comes back to the foreground or the network returns, and every minute while
 * visible; and the server says it too (426) to any request of an old one. Once true, it stays so.
 */
export function useUpdateRequired(
  current: string = WEB_VERSION,
  intervalMs: number = VERSION_POLL_MS,
): boolean {
  const [outdated, setOutdated] = useState(false);
  useEffect(() => {
    if (current === DEV_VERSION || outdated) return;
    let alive = true;
    const check = () => {
      void fetchServedVersion().then((served) => {
        if (alive && isOutdated(current, served)) setOutdated(true);
      });
    };
    const whenVisible = () => {
      if (document.visibilityState === 'visible') check();
    };
    check();
    const timer = setInterval(whenVisible, intervalMs);
    document.addEventListener('visibilitychange', whenVisible);
    window.addEventListener('online', check);
    const stop = onOutdated(() => setOutdated(true));
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', whenVisible);
      window.removeEventListener('online', check);
      stop();
    };
  }, [current, intervalMs, outdated]);
  return outdated;
}
