#!/usr/bin/env node
/* global process, setTimeout, setInterval, URL */
// Stand-in for `claude -p` in tests. Reads the prompt from stdin and acts on it:
//   replay:<fixture>   prints a captured stream-json fixture line by line
//   hang               prints an init line and waits for a signal
//   hang-ignore-sigint same, but ignores SIGINT (tests the SIGTERM escalation)
//   crash              writes to stderr and exits 1
//   sleep:<ms>         prints init, waits <ms>, prints a result
// Every call is recorded in <cwd>/.fake-claude.json (argv, env, prompt, signals).
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const here = new URL('.', import.meta.url).pathname;
const record = join(process.cwd(), '.fake-claude.json');
const signalsLog = join(process.cwd(), '.fake-claude-signals');

let prompt = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) prompt += chunk;

writeFileSync(
  record,
  JSON.stringify({ argv: process.argv.slice(2), env: process.env, prompt, cwd: process.cwd() }),
);

const init = (id = 'fake-session') =>
  JSON.stringify({ type: 'system', subtype: 'init', session_id: id, cwd: process.cwd() });
const result = (id = 'fake-session') =>
  JSON.stringify({ type: 'result', subtype: 'success', session_id: id, result: 'listo' });
const resumeIndex = process.argv.indexOf('--resume');
const sessionId = resumeIndex > 0 ? process.argv[resumeIndex + 1] : 'fake-session';

if (prompt.startsWith('replay:')) {
  const lines = readFileSync(join(here, '..', 'fixtures', prompt.slice(7).trim()), 'utf8').split(
    '\n',
  );
  for (const line of lines) {
    if (line.trim() === '') continue;
    process.stdout.write(`${line}\n`);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  process.exit(0);
} else if (prompt.startsWith('hang')) {
  const ignore = prompt.startsWith('hang-ignore-sigint');
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      appendFileSync(signalsLog, `${signal}\n`);
      if (!(ignore && signal === 'SIGINT')) process.exit(130);
    });
  }
  process.stdout.write(`${init(sessionId)}\n`);
  setInterval(() => undefined, 1000);
} else if (prompt.startsWith('crash')) {
  process.stderr.write(`boom with ${process.env.CLAUDE_CODE_OAUTH_TOKEN ?? 'no-token'}\n`);
  process.exit(1);
} else if (prompt.startsWith('sleep:')) {
  process.stdout.write(`${init(sessionId)}\n`);
  await new Promise((resolve) => setTimeout(resolve, Number(prompt.slice(6))));
  process.stdout.write(`${result(sessionId)}\n`);
  process.exit(0);
} else {
  process.stdout.write(`${init(sessionId)}\n${result(sessionId)}\n`);
  process.exit(0);
}
