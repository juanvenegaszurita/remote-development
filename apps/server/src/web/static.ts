import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';
import type { FastifyInstance } from 'fastify';

import '../auth/index.js';

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

/** Same-origin only; no inline scripts. Inline styles stay for React style props. */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join('; ');

function listFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listFiles(path);
    // Regular files only: a symlink in dist must not serve something outside it.
    return entry.isFile() ? [path] : [];
  });
}

/**
 * Serves the built PWA (apps/web/dist). Every file gets its own public route, read once at
 * startup; anything else (including /api) keeps the access check. Navigation lives in the
 * URL hash, so no SPA fallback is needed.
 */
export function registerWebApp(app: FastifyInstance, distDir: string): number {
  if (!existsSync(join(distDir, 'index.html'))) {
    app.log.warn({ distDir }, 'PWA build not found; serving the API only');
    return 0;
  }
  const files = listFiles(distDir);
  for (const file of files) {
    const rel = relative(distDir, file).split(sep).join('/');
    if (rel.startsWith('api/')) continue;
    const body = readFileSync(file);
    const type = CONTENT_TYPES[extname(file)] ?? 'application/octet-stream';
    const isHtml = type.startsWith('text/html');
    const headers: Record<string, string> = {
      'content-type': type,
      // Hashed bundles never change; everything else is revalidated.
      'cache-control': rel.startsWith('assets/')
        ? 'public, max-age=31536000, immutable'
        : 'no-cache',
      'last-modified': statSync(file).mtime.toUTCString(),
      ...(isHtml ? { 'content-security-policy': CONTENT_SECURITY_POLICY } : {}),
    };
    const urls = rel === 'index.html' ? ['/', '/index.html'] : [`/${rel}`];
    for (const url of urls) {
      app.get(url, { config: { public: true } }, async (_request, reply) =>
        reply.headers(headers).send(body),
      );
    }
  }
  return files.length;
}
