/* global process, console */
// Versions and tags of a deploy of `main` (F38).
//
//   node scripts/release.mjs            says what it would release
//   node scripts/release.mjs --apply    writes the versions, commits them and tags them
//
// The web (apps/web) and the server (apps/server) have each their own version: it goes up only
// when something that ships in it changed, by the Conventional Commits since its last tag
// (`web-vX.Y.Z`, `server-vX.Y.Z`). The shared package ships in both. It does not push: the
// workflow does, and asks Coolify to deploy that commit.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Files that, when they change, change both builds. */
const BOTH = ['package.json', 'package-lock.json', 'tsconfig.base.json'];

export const PARTS = [
  {
    name: 'web',
    dir: 'apps/web',
    prefix: 'web-v',
    paths: ['apps/web/', 'packages/shared/', ...BOTH],
  },
  {
    name: 'server',
    dir: 'apps/server',
    prefix: 'server-v',
    // `deploy/` is the image of the pod: the Dockerfile, its settings and its entrypoint.
    paths: ['apps/server/', 'packages/shared/', 'deploy/', ...BOTH],
  },
];

/** The first version of an app that never had a tag. */
export const FIRST_VERSION = '1.0.0';

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

export function parseSemver(text) {
  const match = SEMVER.exec(text);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

export function compareVersions(a, b) {
  const [x, y] = [parseSemver(a), parseSemver(b)];
  if (!x || !y) throw new Error(`Versión inválida: ${a} / ${b}`);
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

/** The highest `prefix`X.Y.Z of a list of tags, as X.Y.Z; null if there is none. */
export function latestVersion(tags, prefix) {
  const versions = tags
    .filter((tag) => tag.startsWith(prefix) && parseSemver(tag.slice(prefix.length)))
    .map((tag) => tag.slice(prefix.length));
  return versions.length === 0 ? null : versions.sort(compareVersions).at(-1);
}

export function nextVersion(current, bump) {
  const [major, minor, patch] = parseSemver(current) ?? [];
  if (major === undefined) throw new Error(`Versión inválida: ${current}`);
  if (bump === 'major') return `${major + 1}.0.0`;
  if (bump === 'minor') return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

const ORDER = { patch: 1, minor: 2, major: 3 };
/** Types of commit that change nothing that ships. */
const NO_RELEASE = new Set(['docs', 'test', 'style', 'ci']);

/**
 * What a commit asks of the version: `major` (a `!` or BREAKING CHANGE), `minor` (feat), `patch`
 * (anything else that ships), or null (docs, tests, style, ci, and the release commits).
 */
export function bumpOf(subject, body = '') {
  if (/^chore\(release\)/.test(subject)) return null;
  const match = /^(\w+)(\([^)]*\))?(!)?:\s/.exec(subject);
  const type = match?.[1]?.toLowerCase();
  if (match?.[3] === '!' || /^BREAKING[ -]CHANGE:/m.test(body)) return 'major';
  if (type === 'feat') return 'minor';
  if (type !== undefined && NO_RELEASE.has(type)) return null;
  return 'patch';
}

const touches = (files, part) =>
  files.some((file) => part.paths.some((path) => file === path || file.startsWith(path)));

/**
 * What to release, from the commits since each app's last tag. `commits` is `{ [app]: [...] }`
 * (each with subject, body and files) and `versions` the last version of each app (or null).
 */
export function planRelease({ commits, versions }) {
  const plan = {};
  for (const part of PARTS) {
    const relevant = (commits[part.name] ?? []).filter((commit) => touches(commit.files, part));
    let bump = null;
    for (const commit of relevant) {
      const asked = bumpOf(commit.subject, commit.body);
      if (asked !== null && (bump === null || ORDER[asked] > ORDER[bump])) bump = asked;
    }
    const current = versions[part.name] ?? null;
    plan[part.name] =
      bump === null
        ? null
        : {
            current,
            next: current === null ? FIRST_VERSION : nextVersion(current, bump),
            bump: current === null ? 'first' : bump,
            subjects: relevant
              .filter((c) => bumpOf(c.subject, c.body) !== null)
              .map((c) => c.subject),
          };
  }
  return plan;
}

/** `git log` with `--format=%x1e%H%x1f%s%x1f%b%x1f --name-only` as commits. */
export function parseLog(output) {
  return output
    .split('\x1e')
    .filter((record) => record.trim() !== '')
    .map((record) => {
      const [hash = '', subject = '', body = '', files = ''] = record.split('\x1f');
      return {
        hash: hash.trim(),
        subject: subject.trim(),
        body: body.trim(),
        files: files
          .split('\n')
          .map((file) => file.trim())
          .filter(Boolean),
      };
    });
}

const LOG_FORMAT = '--format=%x1e%H%x1f%s%x1f%b%x1f';

/**
 * Plans (and with `apply`, writes, commits and tags) the release of the repository in `root`.
 * `git` is injected so a test can run it on a repository of its own.
 */
export function release({ root, apply = false, git = defaultGit(root) }) {
  const tags = git(['tag', '--list']).split('\n').filter(Boolean);
  const versions = {};
  const commits = {};
  for (const part of PARTS) {
    const last = latestVersion(tags, part.prefix);
    versions[part.name] = last;
    const range = last === null ? [] : [`${part.prefix}${last}..HEAD`];
    commits[part.name] = parseLog(
      git(['log', '--no-merges', LOG_FORMAT, '--name-only', ...range, '--']),
    );
  }
  const plan = planRelease({ commits, versions });
  const released = PARTS.filter((part) => plan[part.name] !== null);
  const result = { plan, released: released.length > 0, applied: false };
  if (!apply || !result.released) return result;

  if (git(['status', '--porcelain']).trim() !== '') {
    throw new Error(
      'El árbol de trabajo tiene cambios sin commitear: no se puede hacer un release.',
    );
  }
  for (const part of released) setPackageVersion(root, part, plan[part.name].next);
  setLockVersions(
    root,
    Object.fromEntries(released.map((part) => [part.dir, plan[part.name].next])),
  );
  const summary = released.map((part) => `${part.name} ${plan[part.name].next}`).join(', ');
  const body = released
    .map(
      (part) =>
        `${part.name} ${plan[part.name].next}\n${plan[part.name].subjects
          .slice(0, 30)
          .map((s) => `- ${s}`)
          .join('\n')}`,
    )
    .join('\n\n');
  git(['add', ...released.map((part) => `${part.dir}/package.json`), 'package-lock.json']);
  // `[skip ci]`: this commit must not start another release.
  git(['commit', '-m', `chore(release): ${summary} [skip ci]`, '-m', body]);
  for (const part of released) {
    const tag = `${part.prefix}${plan[part.name].next}`;
    git([
      'tag',
      '-a',
      tag,
      '-m',
      `${part.name} ${plan[part.name].next}\n\n${plan[part.name].subjects.map((s) => `- ${s}`).join('\n')}`,
    ]);
  }
  return { ...result, applied: true };
}

function defaultGit(root) {
  return (args) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
}

/** Changes only the `version` of a package.json, leaving the rest as it was written. */
function setPackageVersion(root, part, version) {
  const path = join(root, part.dir, 'package.json');
  const text = readFileSync(path, 'utf8');
  const next = text.replace(/("version"\s*:\s*)"[^"]*"/, `$1"${version}"`);
  if (next === text && !text.includes(`"version": "${version}"`)) {
    throw new Error(`No se encontró "version" en ${part.dir}/package.json`);
  }
  writeFileSync(path, next);
}

/** The lockfile keeps the version of each workspace: it has to say the same. */
function setLockVersions(root, versions) {
  const path = join(root, 'package-lock.json');
  const lock = JSON.parse(readFileSync(path, 'utf8'));
  for (const [dir, version] of Object.entries(versions)) {
    if (lock.packages?.[dir]) lock.packages[dir].version = version;
  }
  writeFileSync(path, `${JSON.stringify(lock, null, 2)}\n`);
}

function main() {
  const apply = process.argv.includes('--apply');
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  const result = release({ root, apply });
  for (const part of PARTS) {
    const item = result.plan[part.name];
    console.log(
      item === null
        ? `${part.name}: sin cambios`
        : `${part.name}: ${item.current ?? '—'} → ${item.next} (${item.bump})`,
    );
  }
  if (!result.released) console.log('Nada que publicar: no hay versión nueva.');
  else if (!apply)
    console.log('Es solo un ensayo: con --apply se escribe, se hace commit y se crean los tags.');
  if (process.env.GITHUB_OUTPUT) {
    const lines = [`released=${result.applied}`];
    for (const part of PARTS) {
      lines.push(`${part.name}=${result.plan[part.name]?.next ?? ''}`);
    }
    appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
