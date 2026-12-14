import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { RESERVED_REPO_FOLDERS } from '@devpod/shared';
import type { WorkspaceRepo } from './repos.js';

/**
 * Files DevPod keeps in the principal repo's folder for projects with several repos (F5).
 * None of them is committed: each one is excluded in the principal's .git/info/exclude.
 */
export const WORKSPACE_RULES_FILE = '.claude/rules/devpod-workspace.md';
export const GRAPHIFY_IGNORE_FILE = '.graphifyignore';

const MD_MARKER = '<!-- devpod:workspace -->';
const IGNORE_MARKER = '# devpod:workspace';

/** Folder names an extra repo cannot take: tool folders and every dot-folder. */
export function isReservedFolder(folder: string): boolean {
  return folder.startsWith('.') || RESERVED_REPO_FOLDERS.includes(folder);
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

/** Adds lines to the principal's .git/info/exclude that are not there yet. */
export async function ensureExcluded(resolve: Resolve, entries: readonly string[]): Promise<void> {
  const file = await resolve('.git/info/exclude');
  await mkdir(await resolve('.git/info'), { recursive: true });
  const current = await readFile(file, 'utf8').catch(() => '');
  const lines = new Set(current.split('\n').map((line) => line.trim()));
  const missing = entries.filter((entry) => !lines.has(entry));
  if (missing.length === 0) return;
  const prefix = current === '' || current.endsWith('\n') ? '' : '\n';
  await appendFile(file, `${prefix}${missing.join('\n')}\n`);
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
      `| ${repo.principal ? '`.` (this folder, principal repo)' : `\`${repo.path}/\``} | ${roleText[repo.role]} | ${repoLabel(repo.repoUrl)} | \`${repo.previewBranch}\` |`,
  );
  return `${MD_MARKER}
# Workspace: ${projectName}

Written by DevPod and rewritten whenever the project's repos change: do not edit it.

This project is a workspace of ${repos.length} git repositories that you work on together. Each folder below is its own repository, with its own history:

| Folder | Role | GitHub | Preview branch |
| --- | --- | --- | --- |
${rows.join('\n')}

- The principal repo ignores the other folders (they are excluded in its \`.git/info/exclude\`). Run git from inside the folder of the repo you change (for example \`cd ${repos.find((r) => !r.principal)?.path ?? 'web'} && git status\`) and commit there; never add one repo to another.
- Specs (\`specs/\`, \`.specify/\`) live in the principal repo and cover every repo: the constitution and each spec describe the whole workspace, and in plans and task lists each task starts with the folder of the repo it changes (for example \`web/: add the price to the cart\`).
- A Spec-Driven feature has one branch name for every repo: DevPod commits each task in every repo that changed and pushes the feature branch in each one when it publishes.
- Never push: DevPod publishes each repo to its preview branch.
`;
}

/**
 * Rewrites the workspace files after the repos change: the rules Claude reads and the
 * .graphifyignore that brings the extra repos back into the single graph (Graphify honors
 * .git/info/exclude, and a nearer `!` pattern re-includes). With no extra repo left, the
 * files DevPod wrote are removed. A .graphifyignore that the repo itself has is never
 * touched (then the graph only covers the principal).
 */
export async function writeWorkspaceFiles(
  resolve: Resolve,
  projectName: string,
  repos: readonly WorkspaceRepo[],
): Promise<void> {
  const extras = repos.filter((repo) => !repo.principal && repo.status === 'ready');
  await ensureExcluded(resolve, [`/${WORKSPACE_RULES_FILE}`, `/${GRAPHIFY_IGNORE_FILE}`]);

  const rulesPath = await resolve(WORKSPACE_RULES_FILE);
  const ignorePath = await resolve(GRAPHIFY_IGNORE_FILE);
  const ours = async (path: string, marker: string): Promise<boolean | null> => {
    const text = await readFile(path, 'utf8').catch(() => null);
    return text === null ? null : text.startsWith(marker);
  };

  if (extras.length === 0) {
    if ((await ours(rulesPath, MD_MARKER)) === true) await rm(rulesPath, { force: true });
    if ((await ours(ignorePath, IGNORE_MARKER)) === true) await rm(ignorePath, { force: true });
    return;
  }

  await mkdir(await resolve('.claude/rules'), { recursive: true });
  if ((await ours(rulesPath, MD_MARKER)) !== false) {
    await writeFile(rulesPath, workspaceRules(projectName, [repos[0], ...extras].filter(isRepo)));
  }
  if ((await ours(ignorePath, IGNORE_MARKER)) !== false) {
    const lines = extras.map((repo) => `!/${repo.path}/`);
    await writeFile(
      ignorePath,
      `${IGNORE_MARKER} (written by DevPod: the extra repos of the project)\n${lines.join('\n')}\n`,
    );
  }
}

const isRepo = (repo: WorkspaceRepo | undefined): repo is WorkspaceRepo => repo !== undefined;
