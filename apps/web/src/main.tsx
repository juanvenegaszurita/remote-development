import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import './index.css';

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
