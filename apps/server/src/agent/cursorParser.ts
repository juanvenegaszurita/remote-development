import type { StreamEvent } from '@devpod/shared';
import { z } from 'zod';
import {
  clipToolInput,
  summarizeToolInput,
  TOOL_OUTPUT_LIMIT,
  type ParserWarning,
} from './parser.js';

/**
 * `cursor-agent -p --output-format stream-json` (F22), as its documentation describes it; it
 * could not be checked against a real Cursor CLI when this was written. One JSON object per
 * line, with a `session_id`:
 *
 *   {"type":"system","subtype":"init","apiKeySource":"env","cwd":"...","session_id":"...","model":"...","permissionMode":"..."}
 *   {"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"..."}]},"session_id":"..."}
 *   {"type":"tool_call","subtype":"started","call_id":"...","tool_call":{"readToolCall":{"args":{"path":"x"}}}}
 *   {"type":"tool_call","subtype":"completed","call_id":"...","tool_call":{"readToolCall":{"args":{...},"result":{"success":{...}}}}}
 *   {"type":"result","subtype":"success","is_error":false,"duration_ms":1234,"result":"...","session_id":"..."}
 *
 * It is read leniently: fields that are not there or lines of a kind that is not known are
 * skipped with a warning, never an exception, so a CLI that changes a detail degrades the chat
 * instead of breaking it. The events are the same ones the Claude parser makes, so the PWA does
 * not know which provider it is showing.
 */

const lineSchema = z.looseObject({ type: z.string(), subtype: z.string().optional() });

const initSchema = z.looseObject({
  session_id: z.string().default(''),
  model: z.string().default(''),
  cwd: z.string().default(''),
  permissionMode: z.string().default(''),
  apiKeySource: z.string().default('unknown'),
});

const textBlockSchema = z.looseObject({ type: z.string(), text: z.string().optional() });
const assistantSchema = z.looseObject({
  session_id: z.string().optional(),
  message: z.looseObject({
    id: z.string().optional(),
    content: z.union([z.string(), z.array(textBlockSchema)]).default([]),
  }),
});

const toolCallSchema = z.looseObject({
  subtype: z.string().optional(),
  call_id: z.string(),
  tool_call: z.record(z.string(), z.unknown()),
});

const resultSchema = z.looseObject({
  subtype: z.string().default('success'),
  is_error: z.boolean().default(false),
  result: z.string().default(''),
  duration_ms: z.number().nullish(),
  session_id: z.string().default(''),
});

/** The names Claude's tool cards already know, so a Cursor tool looks like the same tool. */
const TOOL_NAMES: Record<string, string> = {
  readToolCall: 'Read',
  writeToolCall: 'Write',
  editToolCall: 'Edit',
  deleteToolCall: 'Delete',
  shellToolCall: 'Bash',
  grepToolCall: 'Grep',
  globToolCall: 'Glob',
  lsToolCall: 'LS',
  semSearchToolCall: 'Search',
  todoToolCall: 'TodoWrite',
};

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** `readToolCall` -> `Read`; the generic `function` call carries its own name. */
function toolOf(toolCall: Record<string, unknown>): {
  name: string;
  args: Record<string, unknown>;
  result: unknown;
} {
  const [key, body] = Object.entries(toolCall)[0] ?? ['', {}];
  const call = record(body);
  if (key === 'function') {
    let args: Record<string, unknown> = {};
    try {
      args = record(JSON.parse(String(call['arguments'] ?? '{}')));
    } catch {
      // Arguments that are not JSON: the card shows the name only.
    }
    return { name: String(call['name'] ?? 'function'), args, result: call['result'] };
  }
  const named = TOOL_NAMES[key];
  const plain = key.replace(/ToolCall$/, '');
  return {
    name: named ?? (plain === '' ? 'Tool' : plain.charAt(0).toUpperCase() + plain.slice(1)),
    args: record(call['args']),
    result: call['result'],
  };
}

/** Cursor says `path`; the cards (and the summary) read Claude's `file_path`. */
function inputFor(name: string, args: Record<string, unknown>): Record<string, unknown> {
  const input = { ...args };
  if (['Read', 'Write', 'Edit', 'Delete'].includes(name) && typeof input['path'] === 'string') {
    input['file_path'] = input['path'];
    delete input['path'];
  }
  if (name === 'Glob' && typeof input['globPattern'] === 'string') {
    input['pattern'] = input['globPattern'];
  }
  return input;
}

/** The text of a tool result and whether it failed. */
function outputOf(result: unknown): { text: string; isError: boolean; truncated: boolean } {
  const body = record(result);
  const failure = body['error'] ?? body['failure'] ?? body['rejected'];
  const success = record(body['success']);
  const picked =
    failure !== undefined
      ? failure
      : (success['content'] ??
        success['stdout'] ??
        success['output'] ??
        success['message'] ??
        (Object.keys(success).length > 0 ? success : (body['output'] ?? result)));
  const raw = typeof picked === 'string' ? picked : (JSON.stringify(picked) ?? '');
  const text = raw.length > TOOL_OUTPUT_LIMIT ? raw.slice(0, TOOL_OUTPUT_LIMIT) : raw;
  return { text, isError: failure !== undefined, truncated: raw.length > TOOL_OUTPUT_LIMIT };
}

/** Turns the stream-json lines of one `cursor-agent` turn into StreamEvents. One per process. */
export class CursorStreamParser {
  private lineNumber = 0;
  private messages = 0;
  private readonly started = new Set<string>();
  readonly warnings: ParserWarning[] = [];

  /** Parses one line (without the trailing newline). Never throws. */
  parseLine(raw: string): StreamEvent[] {
    this.lineNumber += 1;
    const text = raw.trim();
    if (text === '') return [];
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return this.warn('line is not JSON');
    }
    const line = lineSchema.safeParse(json);
    if (!line.success) return this.warn('line has no type');
    const { type, subtype } = line.data;

    if (type === 'system' && subtype === 'init') return this.init(json);
    if (type === 'assistant') return this.assistant(json);
    if (type === 'tool_call') return this.toolCall(json);
    if (type === 'result') return this.result(json);
    // The echo of the prompt, thinking and anything else Cursor adds: nothing to show.
    if (type === 'user' || type === 'system' || type === 'thinking') return [];
    return this.warn(`unknown type ${type}`);
  }

  private warn(reason: string): StreamEvent[] {
    this.warnings.push({ line: this.lineNumber, reason });
    return [];
  }

  private init(json: unknown): StreamEvent[] {
    const init = initSchema.safeParse(json);
    if (!init.success) return this.warn('init has an unexpected shape');
    return [
      {
        type: 'session_init',
        claudeSessionId: init.data.session_id,
        model: init.data.model,
        cwd: init.data.cwd,
        claudeCodeVersion: 'cursor-agent',
        permissionMode: init.data.permissionMode,
        // DevPod runs Cursor inside its own bubblewrap sandbox.
        sandboxEnabled: true,
        apiKeySource: init.data.apiKeySource,
      },
    ];
  }

  private assistant(json: unknown): StreamEvent[] {
    const parsed = assistantSchema.safeParse(json);
    if (!parsed.success) return this.warn('assistant message has an unexpected shape');
    const { content, id } = parsed.data.message;
    const text =
      typeof content === 'string'
        ? content
        : content
            .filter((block) => block.type === 'text')
            .map((block) => block.text ?? '')
            .join('');
    if (text === '') return [];
    this.messages += 1;
    return [{ type: 'text_delta', messageId: id ?? `cursor-${this.messages}`, text }];
  }

  private toolCall(json: unknown): StreamEvent[] {
    const parsed = toolCallSchema.safeParse(json);
    if (!parsed.success) return this.warn('tool call has an unexpected shape');
    const { call_id: id, subtype, tool_call: toolCall } = parsed.data;
    const { name, args, result } = toolOf(toolCall);
    const events: StreamEvent[] = [];
    if (!this.started.has(id)) {
      this.started.add(id);
      const input = inputFor(name, args);
      events.push({
        type: 'tool_use',
        toolUseId: id,
        name,
        input: clipToolInput(input),
        summary: summarizeToolInput(name, input),
      });
    }
    if (subtype === 'completed') {
      const output = outputOf(result);
      events.push({
        type: 'tool_result',
        toolUseId: id,
        isError: output.isError,
        output: output.text,
        truncated: output.truncated,
      });
    }
    return events;
  }

  private result(json: unknown): StreamEvent[] {
    const parsed = resultSchema.safeParse(json);
    if (!parsed.success) return this.warn('result has an unexpected shape');
    return [
      {
        type: 'turn_result',
        claudeSessionId: parsed.data.session_id,
        subtype: parsed.data.subtype,
        isError: parsed.data.is_error,
        result: parsed.data.result,
        durationMs: parsed.data.duration_ms ?? null,
        numTurns: null,
        costUsd: null,
        // Cursor does not report tokens.
        usage: {
          inputTokens: 0,
          outputTokens: 0,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
        },
        permissionDenials: 0,
      },
    ];
  }
}
