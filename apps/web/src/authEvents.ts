/** Raised when the server answers 401: the access ended (logout elsewhere, expiry). */
const UNAUTHORIZED = 'devpod:unauthorized';

export function notifyUnauthorized(): void {
  window.dispatchEvent(new Event(UNAUTHORIZED));
}

export function onUnauthorized(listener: () => void): () => void {
  window.addEventListener(UNAUTHORIZED, listener);
  return () => window.removeEventListener(UNAUTHORIZED, listener);
}
