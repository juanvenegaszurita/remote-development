import { rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

const SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Claude Code keeps what it knows of a conversation outside the project: the transcript under
 * `<home>/.claude/projects/<cwd with every non-alphanumeric character turned into "-">`, and a
 * folder per session in `session-env` and `file-history`. Deleting a project removes them, so
 * a new project with the same name does not find the old conversations.
 *
 * Only paths built here are removed: the encoded folder must be a direct child of
 * `.claude/projects`, and a session id that is not a UUID is skipped.
 */
export async function removeClaudeHistory(input: {
  /** The home of the user the Claude CLI runs as. */
  home: string;
  /** The project folder, as Claude saw it (its `cwd`). */
  projectDir: string;
  /** `claude_session_id` of the project's chats. */
  sessionIds: readonly string[];
}): Promise<void> {
  const claude = join(resolve(input.home), '.claude');
  const encoded = resolve(input.projectDir).replace(/[^a-zA-Z0-9]/g, '-');
  const transcripts = join(claude, 'projects', encoded);
  if (encoded.replace(/-/g, '') !== '' && dirname(transcripts) === join(claude, 'projects')) {
    await rm(transcripts, { recursive: true, force: true });
  }
  for (const id of input.sessionIds) {
    if (!SESSION_ID.test(id)) continue;
    for (const folder of ['session-env', 'file-history']) {
      await rm(join(claude, folder, id), { recursive: true, force: true });
    }
  }
}
