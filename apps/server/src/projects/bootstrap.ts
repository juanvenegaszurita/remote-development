import { appendFile, mkdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { baseEnv, run, runGit } from '../git/exec.js';
import {
  installSpecKit,
  runSpecKit,
  SPECKIT_COMMIT,
  type SpecKitRunner,
} from '../workflows/speckit.js';

export interface GitAuthor {
  name: string;
  email: string;
}

export interface BootstrapInput {
  /** Absolute project folder from ProjectPaths.projectDir; must not exist yet. */
  dir: string;
  /** paths.resolveInProject for this project: every file written inside goes through it. */
  resolve: (relativePath: string) => Promise<string>;
  /** Credential-free URL. https://github.com/... in production, a local path in tests. */
  cloneUrl: string;
  token: string;
  projectName: string;
  author: GitAuthor;
  /**
   * The repo goes in this folder inside `dir`, and `dir` is a plain folder with no git (F18):
   * Graphify and Spec Kit are installed in `dir` and nothing there is committed.
   */
  folder?: string;
  /** 'spec' also installs Spec Kit (specify init) and commits it. Default 'chat'. */
  workflowMode?: 'chat' | 'spec';
}

export interface BootstrapResult {
  /** True when the remote had no commits and an initial commit was created. */
  initializedEmptyRepo: boolean;
  graphifyCommit: boolean;
  /** Spec Kit was installed and committed (Spec-Driven projects). */
  specKitCommit: boolean;
  /** HEAD when the folder is ready: the base of the first diff. */
  headCommit: string;
}

/** Runs graphify inside the project folder. Injected so tests do not need graphify. */
export type GraphifyRunner = (args: readonly string[], cwd: string) => Promise<void>;

export const runGraphify: GraphifyRunner = async (args, cwd) => {
  await run('graphify', args, { cwd, env: baseEnv(), timeoutMs: 10 * 60_000 });
};

const GRAPHIFY_COMMIT = 'chore: set up Graphify for Claude Code';

/**
 * Leaves a project folder ready for Claude:
 * clone (an empty remote clones too) -> initial commit if there are no commits ->
 * Graphify skill installed and committed -> Spec Kit installed and committed (Spec-Driven
 * projects) -> first graph built (graphify-out/ is excluded).
 */
export async function bootstrapProject(
  input: BootstrapInput,
  graphify: GraphifyRunner = runGraphify,
  specify: SpecKitRunner = runSpecKit,
): Promise<BootstrapResult> {
  const { dir, resolve, cloneUrl, token, projectName, author, folder } = input;
  const inFolder = folder !== undefined;
  const repoDir = inFolder ? join(dir, folder) : dir;
  const repoResolve = inFolder
    ? (relativePath: string) => resolve(join(folder, relativePath))
    : resolve;
  if (inFolder) {
    if (await exists(dir)) throw new Error('project folder already exists');
    await mkdir(dir, { recursive: true });
  }
  const { initializedEmptyRepo } = await cloneRepo({
    dir: repoDir,
    resolve: repoResolve,
    cloneUrl,
    token,
    projectName,
    author,
  });
  const git = gitAs(repoDir, author);

  let graphifyCommit = false;
  let specKitCommit = false;
  if (inFolder) {
    // Not a repo: nothing to exclude or commit. The skills, Spec Kit and the graph live here.
    await graphify(['install', '--project', '--platform', 'claude'], dir);
    if (input.workflowMode === 'spec') await installSpecKit(dir, resolve, specify);
  } else {
    // The graph is local output: excluded per clone, without touching the repo's .gitignore.
    await mkdir(await resolve('.git/info'), { recursive: true });
    await appendFile(await resolve('.git/info/exclude'), '\n# devpod\ngraphify-out/\n');

    await graphify(['install', '--project', '--platform', 'claude'], dir);
    if ((await git(['status', '--porcelain'])).trim() !== '') {
      await git(['add', '-A']);
      await git(['commit', '-q', '-m', GRAPHIFY_COMMIT]);
      graphifyCommit = true;
    }

    if (input.workflowMode === 'spec') {
      await installSpecKit(dir, resolve, specify);
      if ((await git(['status', '--porcelain'])).trim() !== '') {
        await git(['add', '-A']);
        await git(['commit', '-q', '-m', SPECKIT_COMMIT]);
        specKitCommit = true;
      }
    }
  }

  await graphify(['update', '.'], dir);
  const headCommit = (await git(['rev-parse', 'HEAD'])).trim();
  return { initializedEmptyRepo, graphifyCommit, specKitCommit, headCommit };
}

export interface CloneInput {
  /** Absolute folder; must not exist yet. */
  dir: string;
  /** Resolves a path inside `dir` (paths.resolveInProject): the README goes through it. */
  resolve: (relativePath: string) => Promise<string>;
  cloneUrl: string;
  token: string;
  projectName: string;
  author: GitAuthor;
}

/** Hardened git in `dir` with a fixed author (no token). */
export function gitAs(dir: string, author: GitAuthor) {
  return (args: readonly string[]): Promise<string> =>
    runGit(['-c', `user.name=${author.name}`, '-c', `user.email=${author.email}`, ...args], {
      cwd: dir,
    });
}

/**
 * Clones a repo with the token only in this git's environment (GIT_ASKPASS), hardened: no
 * user/system config, hooks or credential helpers; the remote URL stays credential-free.
 * An empty remote gets a README and a first commit on main.
 */
export async function cloneRepo(
  input: CloneInput,
): Promise<{ initializedEmptyRepo: boolean; headCommit: string }> {
  const { dir, resolve, cloneUrl, token, projectName, author } = input;
  if (await exists(dir)) throw new Error('repo folder already exists');
  await runGit(['clone', '--', cloneUrl, dir], {
    cwd: join(dir, '..'),
    token,
    timeoutMs: 10 * 60_000,
  });
  const git = gitAs(dir, author);
  let initializedEmptyRepo = false;
  if (!(await hasCommits(git))) {
    await git(['checkout', '-q', '-B', 'main']);
    const readme = await resolve('README.md');
    if (!(await exists(readme))) await writeFile(readme, `# ${projectName}\n`);
    await git(['add', '-A']);
    await git(['commit', '-q', '-m', 'chore: initial commit']);
    initializedEmptyRepo = true;
  }
  const headCommit = (await git(['rev-parse', 'HEAD'])).trim();
  return { initializedEmptyRepo, headCommit };
}

async function hasCommits(git: (args: readonly string[]) => Promise<string>): Promise<boolean> {
  try {
    await git(['rev-parse', '--verify', '-q', 'HEAD']);
    return true;
  } catch {
    return false;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}
