#!/usr/bin/env node
/* global process, setTimeout, setInterval, URL */
// Stand-in for `claude -p` in tests. Reads the prompt from stdin and acts on it:
//   replay:<fixture>[ exit:<n>]  prints a captured stream-json fixture line by line, then
//                      exits with <n> (default 0; the real CLI exits 1 on auth failures)
//   hang               prints an init line and waits for a signal
//   talk:<text>        like hang, but first streams <text> as one text delta
//   hang-ignore-sigint same, but ignores SIGINT (tests the SIGTERM escalation)
//   orphan             starts a background `sleep` in its group, writes its pid, exits 0
//   crash              writes to stderr and exits 1
//   sleep:<ms>         prints init, waits <ms>, prints a result
//   memo:<word>[:<ms>] remembers words per session (state in <cwd>/.fake-sessions) and answers
//                      with the words of earlier turns; --resume of an unknown id fails like
//                      the real CLI 2.1.332 ("No conversation found with session ID")
//   (--output-format json) answers a commit message suggestion
//   (--agent <name>)   answers "agente <name>: <prompt>" (a prompt with FAIL-STEP fails)
//   mcp-init           init with mcp_servers (connectors named broken* failed), then a result
//   leak-mcp           prints its --mcp-config files to stderr and exits 1 (redaction tests)
// Every call is recorded in <cwd>/.fake-claude.json (argv, env, prompt, signals).
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

/** Default session id: a UUID, like the real CLI's. */
const FAKE_SESSION = 'fa4e0000-0000-4000-8000-000000000001';
const here = new URL('.', import.meta.url).pathname;
const record = join(process.cwd(), '.fake-claude.json');
const signalsLog = join(process.cwd(), '.fake-claude-signals');

let prompt = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) prompt += chunk;

const agentsIndex = process.argv.indexOf('--agents');
const agentsFile =
  agentsIndex > 0 ? JSON.parse(readFileSync(process.argv[agentsIndex + 1], 'utf8')) : null;
// The --mcp-config values that are files (the connectors' one, F12), as read at start.
const mcpFiles = process.argv
  .flatMap((arg, i) => (arg === '--mcp-config' ? [process.argv[i + 1]] : []))
  .filter((value) => value !== undefined && existsSync(value));
const mcp = mcpFiles.map((file) => ({ file, config: JSON.parse(readFileSync(file, 'utf8')) }));
const agentIndex = process.argv.indexOf('--agent');
const agentName = agentIndex > 0 ? process.argv[agentIndex + 1] : null;
writeFileSync(
  record,
  JSON.stringify({
    argv: process.argv.slice(2),
    env: process.env,
    prompt,
    cwd: process.cwd(),
    agents: agentsFile,
    mcp,
  }),
);
// Every orchestration step, in order (the record above keeps only the last call).
if (agentName !== null) {
  appendFileSync(
    join(process.cwd(), '.fake-claude-steps'),
    `${JSON.stringify({ agent: agentName, prompt })}\n`,
  );
}

const init = (id = FAKE_SESSION) =>
  JSON.stringify({ type: 'system', subtype: 'init', session_id: id, cwd: process.cwd() });
const result = (id = FAKE_SESSION) =>
  JSON.stringify({ type: 'result', subtype: 'success', session_id: id, result: 'listo' });
const resumeIndex = process.argv.indexOf('--resume');
const sessionId = resumeIndex > 0 ? process.argv[resumeIndex + 1] : FAKE_SESSION;

if (process.argv.includes('json')) {
  // Commit message suggestion (--output-format json): echo a fixed message.
  const failing = prompt.includes('FAIL-SUGGEST');
  process.stdout.write(
    `${JSON.stringify({ type: 'result', subtype: failing ? 'error' : 'success', is_error: failing, result: failing ? '' : '```\nfeat: fake suggestion\n```' })}\n`,
  );
  process.exit(0);
} else if (prompt.startsWith('replay:')) {
  const [fixture, exitArg] = prompt.slice(7).trim().split(/\s+/);
  const lines = readFileSync(join(here, '..', 'fixtures', fixture), 'utf8').split('\n');
  for (const line of lines) {
    if (line.trim() === '') continue;
    process.stdout.write(`${line}\n`);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  process.exit(exitArg?.startsWith('exit:') ? Number(exitArg.slice(5)) : 0);
} else if (prompt.startsWith('hang') || prompt.startsWith('talk:')) {
  const ignore = prompt.startsWith('hang-ignore-sigint');
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      appendFileSync(signalsLog, `${signal}\n`);
      if (!(ignore && signal === 'SIGINT')) process.exit(130);
    });
  }
  process.stdout.write(`${init(sessionId)}\n`);
  if (prompt.startsWith('talk:')) {
    const delta = {
      type: 'stream_event',
      event: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: prompt.slice(5).trim() },
      },
      session_id: sessionId,
      parent_tool_use_id: null,
      uuid: randomUUID(),
      api_message_id: 'msg_fake_talk',
    };
    process.stdout.write(`${JSON.stringify(delta)}\n`);
  }
  setInterval(() => undefined, 1000);
} else if (prompt.startsWith('memo:')) {
  const [, word, delay] = prompt.trim().split(':');
  const dir = join(process.cwd(), '.fake-sessions');
  mkdirSync(dir, { recursive: true });
  const resumed = resumeIndex > 0 ? process.argv[resumeIndex + 1] : undefined;
  if (resumed && !existsSync(join(dir, `${resumed}.json`))) {
    process.stdout.write(
      `${JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 0, session_id: resumed, result: '' })}\n`,
    );
    process.stderr.write(`No conversation found with session ID: ${resumed}\n`);
    process.exit(1);
  }
  const id = resumed ?? randomUUID();
  const file = join(dir, `${id}.json`);
  const words = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
  process.stdout.write(`${init(id)}\n`);
  if (delay) await new Promise((resolve) => setTimeout(resolve, Number(delay)));
  const answer = words.length > 0 ? `recuerdo: ${words.join(', ')}` : 'no recuerdo nada';
  process.stdout.write(
    `${JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: answer } }, api_message_id: `m-${randomUUID()}` })}\n`,
  );
  writeFileSync(file, JSON.stringify([...words, word]));
  process.stdout.write(
    `${JSON.stringify({ type: 'result', subtype: 'success', session_id: id, result: answer, num_turns: 1, duration_ms: 5, total_cost_usd: 0.001 })}\n`,
  );
  process.exit(0);
} else if (prompt.startsWith('mcp-init')) {
  // Its connectors in init: names starting with "broken" did not connect; devpod neither.
  const servers = mcp.flatMap(({ config }) => Object.keys(config.mcpServers));
  const mcpServers = [...servers, 'devpod'].map((name) => ({
    name,
    status: name.startsWith('broken') || name === 'devpod' ? 'failed' : 'connected',
  }));
  const line = JSON.parse(init(sessionId));
  process.stdout.write(
    `${JSON.stringify({ ...line, mcp_servers: mcpServers })}\n${result(sessionId)}\n`,
  );
  process.exit(0);
} else if (prompt.startsWith('leak-mcp')) {
  process.stderr.write(mcp.map(({ config }) => JSON.stringify(config)).join('\n'));
  process.exit(1);
} else if (prompt.startsWith('orphan')) {
  const { spawn } = await import('node:child_process');
  const child = spawn('sleep', ['60'], { stdio: 'ignore' });
  child.unref();
  writeFileSync(join(process.cwd(), '.fake-orphan-pid'), String(child.pid));
  process.stdout.write(`${init(sessionId)}\n${result(sessionId)}\n`);
  process.exit(0);
} else if (prompt.startsWith('crash')) {
  process.stderr.write(`boom with ${process.env.CLAUDE_CODE_OAUTH_TOKEN ?? 'no-token'}\n`);
  process.exit(1);
} else if (prompt.startsWith('sleep:')) {
  process.stdout.write(`${init(sessionId)}\n`);
  await new Promise((resolve) => setTimeout(resolve, Number(prompt.slice(6))));
  process.stdout.write(`${result(sessionId)}\n`);
  process.exit(0);
} else if (agentName !== null) {
  const id = randomUUID();
  process.stdout.write(`${init(id)}\n`);
  if (prompt.includes('FAIL-STEP')) {
    process.stderr.write('step failed\n');
    process.exit(1);
  }
  const answer = `agente ${agentName}: ${prompt.trim().split('\n')[0]}`;
  process.stdout.write(
    `${JSON.stringify({ type: 'result', subtype: 'success', session_id: id, result: answer, num_turns: 1, duration_ms: 5 })}\n`,
  );
  process.exit(0);
} else {
  process.stdout.write(`${init(sessionId)}\n${result(sessionId)}\n`);
  process.exit(0);
}
