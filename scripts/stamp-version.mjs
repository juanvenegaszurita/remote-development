/* global process, console, URL */
// Writes `version.json` next to the build of each app (F36): the version of its package.json, the
// commit it was built from and when. The server reads them at startup, so it knows which web it
// serves and which server it is, and the PWA compares its own version with the one it is served.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** The apps that are versioned on their own (the shared package travels inside both). */
export const APPS = [
  { app: 'web', dir: 'apps/web' },
  { app: 'server', dir: 'apps/server' },
];

const SHA = /^[0-9a-f]{7,40}$/i;

/** A commit id, or "unknown" when the build was not made from one. */
export function commitOf(value) {
  const text = String(value ?? '').trim();
  return SHA.test(text) ? text.toLowerCase() : 'unknown';
}

/**
 * Stamps the build of each app. It needs the build to exist: a version without its files would
 * hide a broken image.
 */
export function stampVersions({ root, commit, now = new Date() }) {
  const stamped = {};
  for (const { app, dir } of APPS) {
    const pkg = JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'));
    const dist = join(root, dir, 'dist');
    if (!existsSync(dist)) {
      throw new Error(
        `Falta el build de ${dir}: corre «npm run build» antes de sellar la versión.`,
      );
    }
    const info = {
      app,
      version: String(pkg.version),
      commit: commitOf(commit),
      builtAt: now.toISOString(),
    };
    writeFileSync(join(dist, 'version.json'), `${JSON.stringify(info, null, 2)}\n`);
    stamped[app] = info;
  }
  return stamped;
}

// `node scripts/stamp-version.mjs` (not when imported by a test).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const commit = process.env.SOURCE_COMMIT ?? process.env.GITHUB_SHA ?? process.env.GIT_COMMIT;
  const stamped = stampVersions({ root, commit });
  for (const info of Object.values(stamped)) {
    console.log(`${info.app} ${info.version} (${info.commit.slice(0, 7)})`);
  }
}
