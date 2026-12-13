import { appendFile, mkdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tokenEnv } from '../git/askpass.js';
import { baseEnv, run } from '../git/exec.js';

export interface GitAuthor {
  name: string;
  email: string;
}

export interface BootstrapInput {
  /** Absolute project folder from ProjectPaths.projectDir; must not exist yet. */
  dir: string;
  /** Credential-free URL. https://github.com/... in production, a local path in tests. */
  cloneUrl: string;
  token: string;
  projectName: string;
  author: GitAuthor;
}

export interface BootstrapResult {
  /** True when the remote had no commits and an initial commit was created. */
  initializedEmptyRepo: boolean;
  graphifyCommit: boolean;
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
 * Graphify skill installed and committed -> first graph built (graphify-out/ is excluded).
 */
export async function bootstrapProject(
  input: BootstrapInput,
  graphify: GraphifyRunner = runGraphify,
): Promise<BootstrapResult> {
  const { dir, cloneUrl, token, projectName, author } = input;
  if (await exists(dir)) throw new Error('project folder already exists');

  // Clone with the token only in git's environment; credential.helper is disabled so
  // nothing is stored on disk, and the remote URL stays credential-free.
  await run('git', ['-c', 'credential.helper=', 'clone', '--', cloneUrl, dir], {
    cwd: join(dir, '..'),
    env: baseEnv(await tokenEnv(token)),
    timeoutMs: 10 * 60_000,
    secrets: [token],
  });

  const git = (args: readonly string[]): Promise<string> =>
    run('git', ['-c', `user.name=${author.name}`, '-c', `user.email=${author.email}`, ...args], {
      cwd: dir,
      env: baseEnv(),
    });

  let initializedEmptyRepo = false;
  if (!(await hasCommits(git))) {
    await git(['checkout', '-q', '-B', 'main']);
    const readme = join(dir, 'README.md');
    if (!(await exists(readme))) await writeFile(readme, `# ${projectName}\n`);
    await git(['add', '-A']);
    await git(['commit', '-q', '-m', 'chore: initial commit']);
    initializedEmptyRepo = true;
  }

  // The graph is local output: excluded per clone, without touching the repo's .gitignore.
  await mkdir(join(dir, '.git', 'info'), { recursive: true });
  await appendFile(join(dir, '.git', 'info', 'exclude'), '\n# devpod\ngraphify-out/\n');

  await graphify(['install', '--project', '--platform', 'claude'], dir);
  let graphifyCommit = false;
  if ((await git(['status', '--porcelain'])).trim() !== '') {
    await git(['add', '-A']);
    await git(['commit', '-q', '-m', GRAPHIFY_COMMIT]);
    graphifyCommit = true;
  }

  await graphify(['update', '.'], dir);
  return { initializedEmptyRepo, graphifyCommit };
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
