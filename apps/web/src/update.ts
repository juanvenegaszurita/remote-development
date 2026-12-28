import { z } from 'zod';
import { exportMessages, importMessages } from './chat/messageDraft.js';
import { exportDrafts, importDrafts } from './files/drafts.js';

/** Where the unsaved work waits while the page reloads to update. */
const DRAFT_KEY = 'devpod-update-draft';
/** Older than this, it is not what the person was doing: it is not brought back. */
const DRAFT_MAX_AGE_MS = 10 * 60_000;
/** The last time the app tried to update by itself (in this tab). */
const ATTEMPT_KEY = 'devpod-update-attempt';
/** If the page still is old after a reload this recent, it does not reload again by itself. */
const RETRY_AFTER_MS = 30_000;

const savedSchema = z.object({
  at: z.number(),
  drafts: z.array(
    z.object({ projectId: z.string(), path: z.string(), text: z.string(), base: z.string() }),
  ),
  messages: z.array(z.object({ key: z.string(), text: z.string() })),
});

/** Keeps what was being edited or written, so an update does not lose it (F37). */
export function saveBeforeUpdate(now = Date.now()): void {
  const drafts = exportDrafts();
  const messages = exportMessages();
  if (drafts.length === 0 && messages.length === 0) return;
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({ at: now, drafts, messages }));
  } catch {
    // No room, or no storage: the update goes ahead without it.
  }
}

/** Brings back what `saveBeforeUpdate` kept, once; call before the app first draws. */
export function restoreAfterUpdate(now = Date.now()): void {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (raw === null) return;
    localStorage.removeItem(DRAFT_KEY);
    const saved = savedSchema.safeParse(JSON.parse(raw));
    if (!saved.success || now - saved.data.at > DRAFT_MAX_AGE_MS) return;
    importDrafts(saved.data.drafts);
    importMessages(saved.data.messages);
  } catch {
    // Not there, or not readable: nothing to bring back.
  }
}

/** Whether the app may reload by itself (not twice in a row if the reload did not help). */
export function mayReloadByItself(now = Date.now()): boolean {
  try {
    const last = Number(sessionStorage.getItem(ATTEMPT_KEY));
    return !(Number.isFinite(last) && last > 0 && now - last < RETRY_AFTER_MS);
  } catch {
    return true;
  }
}

export function markUpdateAttempt(now = Date.now()): void {
  try {
    sessionStorage.setItem(ATTEMPT_KEY, String(now));
  } catch {
    // Without it, a reload that does not help could repeat.
  }
}

/**
 * Throws the old app away and loads the new one (F37): keeps the unsaved work, removes the
 * service worker and its caches (they hold the old files), and reloads the page.
 */
export async function applyUpdate(options: { reload?: () => void } = {}): Promise<void> {
  const reload = options.reload ?? (() => window.location.reload());
  saveBeforeUpdate();
  try {
    const registrations = (await navigator.serviceWorker?.getRegistrations?.()) ?? [];
    await Promise.all(registrations.map((registration) => registration.unregister()));
  } catch {
    // Without a service worker there is nothing to remove.
  }
  try {
    const keys = (await globalThis.caches?.keys?.()) ?? [];
    await Promise.all(
      keys.filter((key) => key.startsWith('devpod-')).map((key) => globalThis.caches.delete(key)),
    );
  } catch {
    // Same: no caches, nothing to clear.
  }
  reload();
}
