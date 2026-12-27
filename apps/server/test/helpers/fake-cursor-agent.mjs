// Stands in for `cursor-agent` in tests (F22). It writes what it was called with to
// `.fake-cursor.json` in its working directory and answers by what the prompt says:
//   FAIL     exits 1 with nothing on stdout
//   AUTH     exits 1 saying the API key is not valid
//   NOCHAT   exits 1 saying the chat does not exist
//   SLEEP    waits until it is stopped
//   TODOSTALL starts the updateTodos tool and then says nothing more (the CLI is stuck)
//   HANGEND  plays the normal turn, result included, and then does not exit
//   BROKEN   prints a line that is not JSON and another of an unknown type, then a result
//   (else)   plays test/fixtures/cursor-explain-repo.jsonl
// `fake-cursor-agent.mjs status` says whether CURSOR_API_KEY is "good-key-0123456789".
/* global process, setInterval, console, URL */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const argv = process.argv.slice(2);

if (argv[0] === 'status') {
  const good = process.env.CURSOR_API_KEY === 'good-key-0123456789';
  console.log(good ? 'Logged in as ana@example.com' : 'Not logged in');
  process.exit(good ? 0 : 1);
}
if (argv[0] === '--version') {
  console.log('0.0.0-fake');
  process.exit(0);
}

const prompt = argv.at(-1) ?? '';
writeFileSync(
  join(process.cwd(), '.fake-cursor.json'),
  JSON.stringify({ argv, cwd: process.cwd(), env: process.env }),
);

const SESSION = '9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d';

if (prompt.includes('FAIL')) process.exit(1);
if (prompt.includes('AUTH')) {
  console.error('Unauthorized: invalid API key');
  process.exit(1);
}
if (prompt.includes('NOCHAT')) {
  console.error('Error: chat not found');
  process.exit(1);
}
const init = JSON.stringify({
  type: 'system',
  subtype: 'init',
  session_id: SESSION,
  model: 'auto',
  cwd: '/x',
});
if (prompt.includes('TODOSTALL')) {
  console.log(init);
  console.log(
    JSON.stringify({
      type: 'tool_call',
      subtype: 'started',
      call_id: 'todo-1',
      tool_call: {
        updateTodosToolCall: { args: { todos: [{ id: '1', content: 'x', status: 'pending' }] } },
      },
    }),
  );
  setInterval(() => undefined, 1000);
} else if (prompt.includes('HANGEND')) {
  const normal = new URL('../fixtures/cursor-explain-repo.jsonl', import.meta.url);
  for (const line of readFileSync(normal, 'utf8').split('\n')) if (line) console.log(line);
  setInterval(() => undefined, 1000);
} else if (prompt.includes('SLEEP')) {
  console.log(
    JSON.stringify({
      type: 'system',
      subtype: 'init',
      session_id: SESSION,
      model: 'auto',
      cwd: '/x',
    }),
  );
  setInterval(() => undefined, 1000);
} else if (prompt.includes('BROKEN')) {
  console.log('this is not json');
  console.log(JSON.stringify({ type: 'mystery', x: 1 }));
  console.log(
    JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      duration_ms: 1,
      result: 'ok',
      session_id: SESSION,
    }),
  );
} else {
  const fixture = new URL('../fixtures/cursor-explain-repo.jsonl', import.meta.url);
  for (const line of readFileSync(fixture, 'utf8').split('\n')) if (line) console.log(line);
}
