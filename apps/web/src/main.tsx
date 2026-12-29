import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { applyTheme, readMode, watchTheme } from './theme.js';
import { restoreAfterUpdate } from './update.js';
import './index.css';

// Day or night, and following the device while it is on "system" (F41).
applyTheme(readMode());
watchTheme();

// What was being edited or written when the app updated itself comes back (F37).
restoreAfterUpdate();

const root = document.getElementById('root');
if (!root) throw new Error('missing #root');
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Only the built app registers it: in `npm run dev` it would cache Vite's modules.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((error: unknown) => {
      console.warn('no se pudo registrar el service worker', error);
    });
  });
}

// Fetch the Markdown chunk once the page is up, so it is cached before going offline.
window.addEventListener('load', () => {
  void import('./chat/Markdown.js').catch(() => undefined);
});
