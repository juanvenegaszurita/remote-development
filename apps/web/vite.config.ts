import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const { version } = JSON.parse(
  readFileSync(fileURLToPath(new URL('./package.json', import.meta.url)), 'utf8'),
) as { version: string };

export default defineConfig(({ command }) => ({
  plugins: [react(), tailwindcss()],
  // The built app knows its own version (F36); in `npm run dev` it is "dev" and nothing compares.
  define: command === 'build' ? { __WEB_VERSION__: JSON.stringify(version) } : {},
  resolve: {
    // The shared package is compiled only for the server image; the PWA bundles its sources.
    alias: {
      '@devpod/shared': fileURLToPath(
        new URL('../../packages/shared/src/index.ts', import.meta.url),
      ),
    },
  },
  server: {
    // `npm run dev`: the API (and its WebSocket) runs on :3000.
    proxy: { '/api': { target: 'http://127.0.0.1:3000', ws: true } },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      // The service worker is its own entry, served unhashed at /sw.js (scope "/").
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        sw: fileURLToPath(new URL('./src/sw.ts', import.meta.url)),
      },
      output: {
        entryFileNames: (chunk) => (chunk.name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js'),
      },
    },
  },
}));
