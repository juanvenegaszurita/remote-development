import { spawn } from 'node:child_process';
import { claudeEnv } from './runner.js';
import { redact } from '../git/exec.js';

export interface SuggestOptions {
  /** Executable and leading args; tests use [node, fake-claude.mjs]. */
  command?: readonly string[];
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

/** Asks Claude for a commit message for `changes`; the prompt goes through stdin. */
export type CommitMessageSuggester = (projectDir: string, changes: string) => Promise<string>;

/**
 * One short `claude -p` call with no tools, nothing saved and no project settings (the
 * repo's .claude/settings.json could declare hooks). Only the text of the changes is sent.
 */
export function suggestArgs(): string[] {
  return [
    '-p',
    '--output-format',
    'json',
    '--tools',
    '',
    '--no-session-persistence',
    '--disable-slash-commands',
    '--setting-sources',
    'user',
    '--strict-mcp-config',
  ];
}

const INSTRUCTIONS = `Write a git commit message for the changes below.
- Follow the language and style of the recent commits if there are any; otherwise use Conventional Commits in English.
- First line at most 72 characters. Add a short body only if it helps.
- Reply with the commit message only: no quotes, no code fences, no comments.`;

/** One question to Claude with no tools: the whole prompt goes in, the answer text comes out. */
export type ClaudeAsker = (projectDir: string, prompt: string) => Promise<string>;

export function createClaudeAsker(options: SuggestOptions = {}): ClaudeAsker {
  const { command = ['claude'], env = process.env, timeoutMs = 90_000 } = options;
  const [file, ...prefix] = command;
  if (!file) throw new Error('command is empty');

  return (projectDir, prompt) =>
    new Promise((resolve, reject) => {
      // Read at each call: a sign-in from the app (F19) changes the token without a restart.
      const oauth = env['CLAUDE_CODE_OAUTH_TOKEN'];
      const child = spawn(file, [...prefix, ...suggestArgs()], {
        cwd: projectDir,
        env: claudeEnv(env),
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: timeoutMs,
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString('utf8')).slice(-2000);
      });
      child.on('error', reject);
      child.on('close', (code) => {
        try {
          const parsed = JSON.parse(stdout) as unknown;
          if (
            typeof parsed === 'object' &&
            parsed !== null &&
            'result' in parsed &&
            typeof parsed.result === 'string' &&
            !('is_error' in parsed && parsed.is_error === true)
          ) {
            resolve(parsed.result);
            return;
          }
        } catch {
          // Falls through to the error below.
        }
        const detail = oauth ? redact(stderr, [oauth]) : stderr;
        reject(new Error(`claude exited with ${code ?? 'signal'}: ${detail.trim().slice(0, 300)}`));
      });
      child.stdin.on('error', () => undefined);
      child.stdin.end(prompt);
    });
}

export function createCommitMessageSuggester(options: SuggestOptions = {}): CommitMessageSuggester {
  const ask = createClaudeAsker(options);
  return async (projectDir, changes) =>
    cleanSuggestion(await ask(projectDir, `${INSTRUCTIONS}\n\n${changes}`));
}

/** Strips fences or quotes a model may still add. */
export function cleanSuggestion(text: string): string {
  return text
    .trim()
    .replace(/^```[a-z]*\n?/i, '')
    .replace(/\n?```$/, '')
    .replace(/^"(.*)"$/s, '$1')
    .trim()
    .slice(0, 5000);
}
