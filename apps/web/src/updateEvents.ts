/** Raised when the server answers 426: this PWA is older than the one it serves (F37). */
const OUTDATED = 'devpod:outdated';

export function notifyOutdated(): void {
  window.dispatchEvent(new Event(OUTDATED));
}

export function onOutdated(listener: () => void): () => void {
  window.addEventListener(OUTDATED, listener);
  return () => window.removeEventListener(OUTDATED, listener);
}
