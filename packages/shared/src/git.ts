import { z } from 'zod';
import { diffSummarySchema, repoSyncResultSchema } from './changes.js';
import { providerSchema } from './providers.js';

/** The git menu of the Changes tab (F42): branches, pull, push, rebase, stash. */

export const gitBranchSchema = z.object({
  name: z.string(),
  /** It is the branch checked out in the folder. */
  current: z.boolean(),
  /** There is a local branch with this name. */
  local: z.boolean(),
  /** GitHub has it, as of the last fetch (`origin/<name>`). */
  remote: z.boolean(),
  /** Short commit of the local branch, or of GitHub's when it is not local. */
  commit: z.string(),
  /** Local commits GitHub lacks / GitHub's commits missing here, when it is on both sides. */
  ahead: z.number().int().nonnegative().nullable(),
  behind: z.number().int().nonnegative().nullable(),
});
export type GitBranch = z.infer<typeof gitBranchSchema>;

export const gitStatusSchema = z.object({
  repo: z.string(),
  /** Its folder in the project: '' for the principal. */
  path: z.string(),
  /** The branch checked out; null with a detached HEAD. */
  branch: z.string().nullable(),
  /** Short commit of HEAD. */
  head: z.string(),
  /** The repo's preview branch: Publish pushes there. */
  previewBranch: z.string(),
  /** There are changes without a commit (tracked or new files). */
  dirty: z.boolean(),
  /** A rebase or a merge was left half way (conflicts): the AI has to finish it. */
  state: z.enum(['clean', 'rebasing', 'merging']),
  /** Sets of changes saved aside. */
  stashes: z.number().int().nonnegative(),
  /** The last commit has not been pushed and can be undone keeping its changes. */
  canUndoCommit: z.boolean(),
  /** Local branches first (the current one at the top), then those only on GitHub. */
  branches: z.array(gitBranchSchema),
});
export type GitStatus = z.infer<typeof gitStatusSchema>;

const repo = z.string().min(1).max(64).optional();
const branchName = z.string().min(1).max(120);
/** Who solves the conflicts in the conversation the server opens. */
const provider = providerSchema.optional();

/** POST /api/projects/:id/git: one operation on a repo (the principal when `repo` is absent). */
export const gitOperationSchema = z.discriminatedUnion('op', [
  /** Reads the branches from GitHub (no merge): `origin/*` is updated. */
  z.object({ op: z.literal('fetch'), repo }),
  /** Switches to a branch; `create` makes a new one (from `from`, or from HEAD). */
  z.object({
    op: z.literal('checkout'),
    repo,
    branch: branchName,
    create: z.boolean().optional(),
    from: branchName.optional(),
  }),
  z.object({
    op: z.literal('deleteBranch'),
    repo,
    branch: branchName,
    /** Also when it has commits that no other branch has. */
    force: z.boolean().optional(),
  }),
  /**
   * Brings a GitHub branch (the preview one by default) into the current branch: with a merge
   * or with a rebase. Without `repo`, in every repo of the project.
   */
  z.object({
    op: z.literal('pull'),
    repo,
    branch: branchName.optional(),
    mode: z.enum(['merge', 'rebase']),
    provider,
  }),
  /** Pushes the current commit to a GitHub branch (the current branch's name by default). */
  z.object({
    op: z.literal('push'),
    repo,
    branch: branchName.optional(),
    /** `--force-with-lease`: only if GitHub's branch is still the one this pod last saw. */
    force: z.boolean().optional(),
  }),
  /** Puts the current branch on top of another one (local, or `origin/<name>`). */
  z.object({ op: z.literal('rebase'), repo, onto: branchName, provider }),
  z.object({
    op: z.literal('stash'),
    repo,
    action: z.enum(['push', 'pop']),
  }),
  /** `reset --soft HEAD~1`: the last commit goes back to pending changes. */
  z.object({ op: z.literal('undoCommit'), repo }),
]);
export type GitOperation = z.infer<typeof gitOperationSchema>;

export const gitResultSchema = z.object({
  /** What was done, one line per repo or step, in Spanish. */
  lines: z.array(z.string()),
  /** Something failed in at least one repo (`lines` says what). */
  failed: z.boolean(),
  /** Pull only: what each repo did. */
  repos: z.array(repoSyncResultSchema).optional(),
  /** The conversation where the AI solves a conflict, or null. */
  sessionId: z.string().nullable(),
  diff: diffSummarySchema,
});
export type GitResult = z.infer<typeof gitResultSchema>;
