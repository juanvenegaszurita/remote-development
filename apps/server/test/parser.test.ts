import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { streamEventSchema, type StreamEvent } from '@devpod/shared';
import { describe, expect, it } from 'vitest';
import {
  LineBuffer,
  StreamParser,
  summarizeToolInput,
  clipToolInput,
  TOOL_INPUT_FIELD_LIMIT,
  TOOL_OUTPUT_LIMIT,
  TOOL_IMAGE_LIMIT,
  toolImagesOf,
} from '../src/agent/parser.js';

const fixture = (name: string): string =>
  readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8');

function parseAll(text: string): { events: StreamEvent[]; parser: StreamParser } {
  const parser = new StreamParser();
  const buffer = new LineBuffer();
  const events = [...buffer.push(text), ...buffer.flush()].flatMap((line) =>
    parser.parseLine(line),
  );
  return { events, parser };
}

const ofType = <T extends StreamEvent['type']>(events: StreamEvent[], type: T) =>
  events.filter((e): e is Extract<StreamEvent, { type: T }> => e.type === type);

const textOf = (events: StreamEvent[]): string =>
  ofType(events, 'text_delta')
    .map((e) => e.text)
    .join('');

describe('real fixtures (captured in the pod, CLI 2.1.332)', () => {
  it.each([
    'explain-repo.jsonl',
    'git-push-denied.jsonl',
    'explain-sandbox-unavailable.jsonl',
    'browser-screenshot.jsonl',
  ])('%s: every event matches the shared schema and no line is rejected', (name) => {
    const { events, parser } = parseAll(fixture(name));
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) expect(() => streamEventSchema.parse(event)).not.toThrow();
    expect(parser.warnings).toEqual([]);
  });

  it('explain-repo: init, tools, results, streamed text and the final result', () => {
    const { events } = parseAll(fixture('explain-repo.jsonl'));

    expect(events[0]).toEqual({
      type: 'session_init',
      claudeSessionId: '6361a41b-5d19-4228-baeb-7c99e68eb18a',
      model: 'claude-sonnet-5-5',
      cwd: '/workspace/projects/prueba',
      mcpServers: [],
      claudeCodeVersion: '2.1.332',
      permissionMode: 'acceptEdits',
      sandboxEnabled: true,
      apiKeySource: 'none',
    });

    const tools = ofType(events, 'tool_use');
    expect(tools.map((t) => [t.name, t.summary])).toEqual([
      [
        'Bash',
        'ls -la && git ls-files | head -50 && cat README* 2>/dev/null | head -50 && ls graphify-out',
      ],
      [
        'Bash',
        'head -60 graphify-out/GRAPH_REPORT.md; cat graphify-out/manifest.json | head -20; ls .claude',
      ],
    ]);

    const results = ofType(events, 'tool_result');
    expect(results).toHaveLength(2);
    expect(results.every((r) => !r.isError)).toBe(true);
    expect(results[0]?.output).toContain('README.md');
    expect(results[1]?.output).toContain('# Graph Report - prueba');

    const final = ofType(events, 'turn_result');
    expect(final).toHaveLength(1);
    expect(textOf(events)).toBe(final[0]?.result);
    expect(final[0]).toMatchObject({
      claudeSessionId: '6361a41b-5d19-4228-baeb-7c99e68eb18a',
      subtype: 'success',
      isError: false,
      numTurns: 3,
      costUsd: 0.0425503,
      permissionDenials: 0,
      usage: { inputTokens: 6, outputTokens: 722, cacheReadInputTokens: 55903 },
    });
    expect(events.at(-1)?.type).toBe('turn_result');
    expect(ofType(events, 'rate_limit')[0]).toEqual({
      type: 'rate_limit',
      status: 'allowed',
      rateLimitType: 'five_hour',
      resetsAt: 1797192600,
      utilization: 0.11,
      windows: {
        fiveHour: { utilization: 0.11, resetsAt: 1797192600 },
        sevenDay: { utilization: 0.08, resetsAt: 1797555600 },
      },
    });
    expect(ofType(events, 'sandbox_unavailable')).toEqual([]);
  });

  it('git-push-denied: one denial with the command, reported once', () => {
    const { events } = parseAll(fixture('git-push-denied.jsonl'));
    expect(ofType(events, 'permission_denied')).toEqual([
      {
        type: 'permission_denied',
        toolUseId: 'toolu_01WRsWNPUe5v9wsSYuVqU9aw',
        toolName: 'Bash',
        summary: 'git push 2>&1',
        message: 'Permission to use Bash with command git push 2>&1 has been denied.',
      },
    ]);
    const result = ofType(events, 'tool_result')[0];
    expect(result).toMatchObject({ isError: true });
    expect(ofType(events, 'turn_result')[0]?.permissionDenials).toBe(1);
  });

  it('explain-sandbox-unavailable: flags the broken sandbox once', () => {
    const { events } = parseAll(fixture('explain-sandbox-unavailable.jsonl'));
    expect(ofType(events, 'sandbox_unavailable')).toEqual([
      {
        type: 'sandbox_unavailable',
        toolUseId: 'toolu_01R4ZFrYXwvfPs4YSAYymAWQ',
        detail: 'bwrap: No permissions to create a new namespace',
      },
    ]);
    // Read on a directory also fails, but that is not a sandbox problem.
    expect(ofType(events, 'tool_result').filter((r) => r.isError)).toHaveLength(2);
    // Text of every assistant message in order; the empty thinking block adds nothing.
    const final = ofType(events, 'turn_result')[0]?.result ?? '';
    expect(textOf(events)).toBe(
      `El sandbox de Bash no puede iniciarse aquí, así que probaré con las herramientas de lectura.${final}`,
    );
  });

  it('parses the same events whatever the chunk boundaries are', () => {
    const text = fixture('explain-repo.jsonl');
    const whole = parseAll(text).events;
    const parser = new StreamParser();
    const buffer = new LineBuffer();
    const bytes = new TextEncoder().encode(text);
    const chunked: StreamEvent[] = [];
    // 7-byte chunks split lines and multi-byte characters (ñ, ó, –).
    for (let i = 0; i < bytes.length; i += 7) {
      for (const line of buffer.push(bytes.subarray(i, i + 7)))
        chunked.push(...parser.parseLine(line));
    }
    for (const line of buffer.flush()) chunked.push(...parser.parseLine(line));
    expect(chunked).toEqual(whole);
  });
});

// Synthetic lines: shapes from the CLI 2.1.332 schema, not captured yet in the pod.
describe('synthetic lines', () => {
  it('a Write tool use summarizes the file path', () => {
    const parser = new StreamParser();
    const events = parser.parseLine(
      JSON.stringify({
        type: 'assistant',
        message: {
          id: 'msg_1',
          content: [
            {
              type: 'tool_use',
              id: 'toolu_w',
              name: 'Write',
              input: { file_path: '/workspace/projects/prueba/HEALTH.md', content: 'OK\n' },
            },
          ],
        },
      }),
    );
    expect(events).toEqual([
      {
        type: 'tool_use',
        toolUseId: 'toolu_w',
        name: 'Write',
        input: { file_path: '/workspace/projects/prueba/HEALTH.md', content: 'OK\n' },
        summary: '/workspace/projects/prueba/HEALTH.md',
      },
    ]);
  });

  it('api_retry', () => {
    const events = new StreamParser().parseLine(
      JSON.stringify({
        type: 'system',
        subtype: 'api_retry',
        attempt: 2,
        max_retries: 10,
        retry_delay_ms: 4000,
        error_status: 529,
        error: 'overloaded_error',
        session_id: 's',
      }),
    );
    expect(events).toEqual([
      {
        type: 'api_retry',
        attempt: 2,
        maxRetries: 10,
        retryDelayMs: 4000,
        errorStatus: 529,
        error: 'overloaded_error',
      },
    ]);
  });

  it('text without partial messages comes from the assistant message', () => {
    const events = new StreamParser().parseLine(
      JSON.stringify({
        type: 'assistant',
        message: { id: 'msg_2', content: [{ type: 'text', text: 'Hola' }] },
      }),
    );
    expect(events).toEqual([{ type: 'text_delta', messageId: 'msg_2', text: 'Hola' }]);
  });

  it('denials only present in the result (older CLIs) are still reported', () => {
    const parser = new StreamParser();
    const events = parser.parseLine(
      JSON.stringify({
        type: 'result',
        session_id: 's',
        permission_denials: [
          { tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'git push origin main' } },
        ],
      }),
    );
    expect(events.map((e) => e.type)).toEqual(['permission_denied', 'turn_result']);
    expect(events[0]).toMatchObject({ summary: 'git push origin main' });
  });

  it('truncates long tool output', () => {
    const events = new StreamParser().parseLine(
      JSON.stringify({
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 't',
              content: [{ type: 'text', text: 'x'.repeat(10_000) }],
            },
          ],
        },
      }),
    );
    expect(events[0]).toMatchObject({ type: 'tool_result', truncated: true, isError: false });
    expect(events[0]?.type === 'tool_result' && events[0].output.length).toBe(TOOL_OUTPUT_LIMIT);
  });

  it('clips long tool inputs but keeps the summary from the full input', () => {
    const content = 'y'.repeat(50_000);
    const events = new StreamParser().parseLine(
      JSON.stringify({
        type: 'assistant',
        message: {
          id: 'm',
          content: [
            {
              type: 'tool_use',
              id: 't',
              name: 'Write',
              input: {
                file_path: 'big.txt',
                content,
                lines: Array.from({ length: 5000 }, (_, i) => i),
              },
            },
          ],
        },
      }),
    );
    const tool = events.find((e) => e.type === 'tool_use');
    expect(tool?.type === 'tool_use' && tool.summary).toBe('big.txt');
    const input = tool?.type === 'tool_use' ? tool.input : {};
    expect(input.file_path).toBe('big.txt');
    expect(typeof input.content === 'string' && input.content.length).toBeLessThan(
      TOOL_INPUT_FIELD_LIMIT + 50,
    );
    expect(typeof input.lines).toBe('string');
    expect(JSON.stringify(input).length).toBeLessThan(3 * TOOL_INPUT_FIELD_LIMIT + 200);
  });

  it('leaves short tool inputs untouched', () => {
    const input = { command: 'npm test', timeout: 1000, flags: { a: true } };
    expect(clipToolInput(input)).toEqual(input);
  });

  it('never throws: bad lines become warnings', () => {
    const parser = new StreamParser();
    expect(parser.parseLine('not json')).toEqual([]);
    expect(parser.parseLine('{"no":"type"}')).toEqual([]);
    expect(parser.parseLine('{"type":"result"}')).toEqual([]);
    expect(parser.parseLine('{"type":"something_new","x":1}')).toEqual([]);
    expect(parser.parseLine('')).toEqual([]);
    expect(parser.warnings.map((w) => [w.line, w.reason])).toEqual([
      [1, 'invalid JSON'],
      [2, 'line without a type'],
      [3, 'unexpected result shape'],
    ]);
  });
});

describe('summarizeToolInput', () => {
  it.each<[string, Record<string, unknown>, string]>([
    ['Bash', { command: 'npm test\nnpm run lint' }, 'npm test'],
    ['Read', { file_path: 'src/a.ts' }, 'src/a.ts'],
    ['Grep', { pattern: 'TODO' }, 'TODO'],
    ['TaskStop', {}, 'TaskStop'],
    ['Bash', { command: 'x'.repeat(300) }, `${'x'.repeat(199)}…`],
  ])('%s %j', (name, input, expected) => {
    expect(summarizeToolInput(name, input)).toBe(expected);
  });
});

describe('LineBuffer', () => {
  it('handles CRLF and a last line without newline', () => {
    const buffer = new LineBuffer();
    expect(buffer.push('a\r\nb\nc')).toEqual(['a', 'b']);
    expect(buffer.push('d\n')).toEqual(['cd']);
    expect(buffer.push('tail')).toEqual([]);
    expect(buffer.flush()).toEqual(['tail']);
    expect(buffer.flush()).toEqual([]);
  });
});

describe('images of a tool result (F7-05)', () => {
  it('browser-screenshot: the screenshot rides off the JSON of the event', () => {
    const { events } = parseAll(fixture('browser-screenshot.jsonl'));
    const result = events.find((e) => e.type === 'tool_result');
    expect(result).toBeDefined();
    if (!result) return;
    const images = toolImagesOf(result);
    expect(images).toHaveLength(1);
    expect(images[0]?.mediaType).toBe('image/png');
    expect(images[0]?.data.subarray(1, 4).toString('latin1')).toBe('PNG');
    // Neither the WebSocket frame nor the stored event carries the bytes.
    expect(JSON.stringify(result)).not.toContain('iVBOR');
    expect(result).toMatchObject({ type: 'tool_result', isError: false });
  });

  it('keeps only allowed types, a few per result, within the size limit', () => {
    const png = Buffer.from('fake png').toString('base64');
    const block = (mediaType: string, data = png) => ({
      type: 'image',
      source: { type: 'base64', media_type: mediaType, data },
    });
    const line = JSON.stringify({
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: 't1',
            content: [
              block('image/svg+xml'),
              block('image/png', 'A'.repeat(8 * 1024 * 1024)),
              ...Array.from({ length: TOOL_IMAGE_LIMIT + 2 }, () => block('image/jpeg')),
              { type: 'text', text: 'listo' },
            ],
          },
        ],
      },
    });
    const { events } = parseAll(`${line}\n`);
    const result = events[0];
    expect(result).toMatchObject({ type: 'tool_result', output: 'listo' });
    if (!result) return;
    const images = toolImagesOf(result);
    expect(images).toHaveLength(TOOL_IMAGE_LIMIT);
    expect(images.every((i) => i.mediaType === 'image/jpeg')).toBe(true);
  });
});

describe('summary of MCP test tools', () => {
  it('shows the element or the app, and nothing instead of repeating the long name', () => {
    expect(
      summarizeToolInput('mcp__browser__browser_click', {
        element: 'Agregar al carro',
        target: '#b',
      }),
    ).toBe('Agregar al carro');
    expect(summarizeToolInput('mcp__devpod__app_logs', { app: 'web' })).toBe('web');
    expect(summarizeToolInput('mcp__devpod__app_start', {})).toBe('');
    expect(summarizeToolInput('Bash', {})).toBe('Bash');
  });
});
