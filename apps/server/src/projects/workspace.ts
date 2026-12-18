import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { RESERVED_REPO_FOLDERS } from '@devpod/shared';
import type { WorkspaceRepo } from './repos.js';

/**
 * Files DevPod keeps in the folder of a project with several repos (F18). That folder is not a
 * repo, so nothing versions them.
 */
export const WORKSPACE_RULES_FILE = '.claude/rules/devpod-workspace.md';
/** Written by the layout before F18, in the first repo's folder: removed when converting. */
export const LEGACY_GRAPHIFY_IGNORE_FILE = '.graphifyignore';

const MD_MARKER = '<!-- devpod:workspace -->';
const IGNORE_MARKER = '# devpod:workspace';

/** Folder names an extra repo cannot take: tool folders and every dot-folder. */
export function isReservedFolder(folder: string): boolean {
  return folder.startsWith('.') || RESERVED_REPO_FOLDERS.includes(folder);
}

/**
 * The folder of a project's first repo when it joins others: its name from the link, or the
 * same with a suffix while another repo takes it or it is reserved.
 */
export function pickPrincipalFolder(repoUrl: string, taken: readonly string[]): string {
  const base = folderFromRepoUrl(repoUrl) || 'repo';
  for (let n = 0; ; n++) {
    const candidate = n === 0 ? base : `${base}-${n === 1 ? 'main' : n}`;
    if (!isReservedFolder(candidate) && !taken.includes(candidate)) return candidate;
  }
}

/** "https://github.com/acme/Mi_Web.git" -> "mi-web". */
export function folderFromRepoUrl(repoUrl: string): string {
  const name =
    repoUrl
      .replace(/\/+$/, '')
      .replace(/\.git$/, '')
      .split('/')
      .at(-1) ?? '';
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
}

type Resolve = (relativePath: string) => Promise<string>;

/** Takes lines out of a repo's .git/info/exclude (what the layout before F18 added). */
export async function removeExcluded(
  resolve: Resolve,
  predicate: (line: string) => boolean,
): Promise<void> {
  const file = await resolve('.git/info/exclude');
  const current = await readFile(file, 'utf8').catch(() => null);
  if (current === null) return;
  const kept = current.split('\n').filter((line) => !predicate(line.trim()));
  const next = kept.join('\n').replace(/\n{3,}/g, '\n\n');
  if (next !== current) await writeFile(file, next);
}

const roleText: Record<WorkspaceRepo['role'], string> = {
  frontend: 'frontend',
  backend: 'backend',
  other: '-',
};

const repoLabel = (url: string) => url.replace(/^https:\/\//, '').replace(/\.git$/, '');

/** What Claude reads about the workspace (a memory file the CLI loads from .claude/rules). */
export function workspaceRules(projectName: string, repos: readonly WorkspaceRepo[]): string {
  const rows = repos.map(
    (repo) =>
      `| \`${repo.path}/\` | ${roleText[repo.role]} | ${repoLabel(repo.repoUrl)} | \`${repo.previewBranch}\` |`,
  );
  return `${MD_MARKER}
# Workspace: ${projectName}

Written by DevPod and rewritten whenever the project's repos change: do not edit it.

This folder is not a git repository. It holds ${repos.length} git repositories side by side that you work on together; each folder below is its own repository, with its own history:

| Folder | Role | GitHub | Preview branch |
| --- | --- | --- | --- |
${rows.join('\n')}

- Run git from inside the folder of the repo you change (for example \`cd ${repos[0]?.path ?? 'web'} && git status\`) and commit there. Never run git in this folder and never add one repo to another.
- A repo can have its own \`CLAUDE.md\` and \`.claude/\`: read the \`CLAUDE.md\` of a repo before you work in it, because only this folder's memory is loaded for you.
- Specs (\`specs/\`, \`.specify/\`) live in this folder, outside every repo, and cover every repo: the constitution and each spec describe the whole workspace, and in plans and task lists each task starts with the folder of the repo it changes (for example \`${repos[0]?.path ?? 'web'}/: add the price to the cart\`).
- A Spec-Driven feature has one branch name for every repo: DevPod commits each task in every repo that changed and pushes the feature branch in each one when it publishes.
- The knowledge graph (\`graphify-out/\`) covers all the repos.
- Never push: DevPod publishes each repo to its preview branch.
`;
}

/**
 * Rewrites the rules Claude reads after the repos change. A project with one repo at its folder
 * has none; a file the repo itself has is never touched (DevPod's own carries a marker).
 */
export async function writeWorkspaceFiles(
  resolve: Resolve,
  projectName: string,
  repos: readonly WorkspaceRepo[],
): Promise<void> {
  const rulesPath = await resolve(WORKSPACE_RULES_FILE);
  const ours = async (path: string, marker: string): Promise<boolean | null> => {
    const text = await readFile(path, 'utf8').catch(() => null);
    return text === null ? null : text.startsWith(marker);
  };

  // The first repo is listed even while its project is still being created.
  const inFolders = repos.filter(
    (repo) => repo.path !== '' && (repo.principal || repo.status === 'ready'),
  );
  if (inFolders.length === 0) {
    if ((await ours(rulesPath, MD_MARKER)) === true) await rm(rulesPath, { force: true });
    return;
  }
  await mkdir(await resolve('.claude/rules'), { recursive: true });
  if ((await ours(rulesPath, MD_MARKER)) !== false) {
    await writeFile(rulesPath, workspaceRules(projectName, inFolders));
  }
}

/**
 * Removes what the layout before F18 left in the first repo's folder: the rules, the
 * .graphifyignore and the lines of .git/info/exclude. Only what carries DevPod's marker.
 */
export async function removeLegacyWorkspaceFiles(
  resolve: Resolve,
  extraFolders: readonly string[],
): Promise<void> {
  for (const [file, marker] of [
    [WORKSPACE_RULES_FILE, MD_MARKER],
    [LEGACY_GRAPHIFY_IGNORE_FILE, IGNORE_MARKER],
  ] as const) {
    const path = await resolve(file);
    const text = await readFile(path, 'utf8').catch(() => null);
    if (text?.startsWith(marker)) await rm(path, { force: true });
  }
  const lines = new Set([
    `/${WORKSPACE_RULES_FILE}`,
    `/${LEGACY_GRAPHIFY_IGNORE_FILE}`,
    ...extraFolders.map((folder) => `/${folder}/`),
  ]);
  await removeExcluded(resolve, (line) => lines.has(line));
}
