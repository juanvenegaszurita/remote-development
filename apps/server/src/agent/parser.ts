import {
  TOOL_IMAGE_TYPES,
  type StreamEvent,
  type ToolImage,
  type UsageWindow,
} from '@devpod/shared';
import { z } from 'zod';

/** Max characters of a tool output sent to the PWA. */
export const TOOL_OUTPUT_LIMIT = 4000;
/** Max characters kept per tool input field (a Write's content, an Edit's strings...). */
export const TOOL_INPUT_FIELD_LIMIT = 2000;

// ---- Input shapes (CLI 2.1.332). Lenient on purpose: unknown fields pass through, ----
// ---- and only the fields we read are checked.                                      ----

const usageSchema = z
  .object({
    input_tokens: z.number().optional(),
    output_tokens: z.number().optional(),
    cache_read_input_tokens: z.number().optional(),
    cache_creation_input_tokens: z.number().optional(),
  })
  .partial();

const contentBlockSchema = z.looseObject({ type: z.string() });

const lineSchema = z.looseObject({ type: z.string(), subtype: z.string().optional() });

const initSchema = z.looseObject({
  session_id: z.string(),
  model: z.string().default(''),
  cwd: z.string().default(''),
  claude_code_version: z.string().default(''),
  permissionMode: z.string().default(''),
  sandbox_enabled: z.boolean().default(false),
  apiKeySource: z.string().default(''),
  mcp_servers: z
    .array(z.looseObject({ name: z.string(), status: z.string().default('') }))
    .optional()
    .catch(undefined),
});

const streamEventLineSchema = z.looseObject({
  event: z.looseObject({
    type: z.string(),
    // message_delta carries a delta without `type` (stop_reason, usage).
    delta: z.looseObject({ type: z.string().optional(), text: z.string().optional() }).optional(),
  }),
  api_message_id: z.string().optional(),
});

const assistantSchema = z.looseObject({
  message: z.looseObject({ id: z.string(), content: z.array(contentBlockSchema) }),
});

const textBlockSchema = z.looseObject({ type: z.literal('text'), text: z.string() });
const toolUseBlockSchema = z.looseObject({
  type: z.literal('tool_use'),
  id: z.string(),
  name: z.string(),
  input: z.record(z.string(), z.unknown()).default({}),
});

const userSchema = z.looseObject({
  message: z.looseObject({ content: z.union([z.string(), z.array(contentBlockSchema)]) }),
});
const toolResultBlockSchema = z.looseObject({
  type: z.literal('tool_result'),
  tool_use_id: z.string(),
  is_error: z.boolean().optional(),
  content: z.unknown(),
});

const permissionDeniedSchema = z.looseObject({
  tool_name: z.string(),
  tool_use_id: z.string(),
  message: z.string().default(''),
});

const apiRetrySchema = z.looseObject({
  attempt: z.number().int(),
  max_retries: z.number().int(),
  retry_delay_ms: z.number().int(),
  error_status: z.number().int().nullable().default(null),
  error: z.unknown(),
});

const windowSchema = z
  .looseObject({ utilization: z.number().optional(), resetsAt: z.number().optional() })
  .optional()
  .catch(undefined);

const usageWindow = (window: z.infer<typeof windowSchema>): UsageWindow | null =>
  window?.utilization === undefined
    ? null
    : { utilization: window.utilization, resetsAt: window.resetsAt ?? null };

const rateLimitSchema = z.looseObject({
  rate_limit_info: z.looseObject({
    status: z.string(),
    rateLimitType: z.string().optional(),
    resetsAt: z.number().optional(),
    unifiedWindows: z.looseObject({ five_hour: windowSchema, seven_day: windowSchema }).optional(),
  }),
});

const resultSchema = z.looseObject({
  session_id: z.string(),
  subtype: z.string().default('success'),
  is_error: z.boolean().default(false),
  result: z.string().default(''),
  duration_ms: z.number().optional(),
  num_turns: z.number().optional(),
  total_cost_usd: z.number().optional(),
  usage: usageSchema.optional(),
  permission_denials: z
    .array(
      z.looseObject({
        tool_name: z.string(),
        tool_use_id: z.string(),
        tool_input: z.record(z.string(), z.unknown()).default({}),
      }),
    )
    .default([]),
});

// ---- Helpers ----

/** One-line description of a tool call for cards and denial notices. */
export function summarizeToolInput(name: string, input: Record<string, unknown>): string {
  const pick = (...keys: string[]): string | undefined => {
    for (const key of keys) {
      const value = input[key];
      if (typeof value === 'string' && value.trim() !== '') return value;
    }
    return undefined;
  };
  const summary =
    pick(
      'command',
      'file_path',
      'notebook_path',
      'path',
      'pattern',
      'url',
      'query',
      'description',
      // MCP test tools (F7): the element clicked, the app started.
      'element',
      'app',
    ) ?? (name.startsWith('mcp__') ? '' : name);
  const firstLine = summary.split('\n')[0] ?? summary;
  return firstLine.length > 200 ? `${firstLine.slice(0, 199)}…` : firstLine;
}

/**
 * The tool input as stored and sent to the PWA: a Write of a whole file must not travel in
 * every snapshot. Strings are cut; other values longer than the limit become a cut JSON string.
 */
export function clipToolInput(input: Record<string, unknown>): Record<string, unknown> {
  const clip = (text: string) =>
    text.length > TOOL_INPUT_FIELD_LIMIT
      ? `${text.slice(0, TOOL_INPUT_FIELD_LIMIT)}… [${text.length - TOOL_INPUT_FIELD_LIMIT} more]`
      : text;
  const clipped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === 'string') {
      clipped[key] = clip(value);
      continue;
    }
    const json = JSON.stringify(value) ?? '';
    clipped[key] = json.length > TOOL_INPUT_FIELD_LIMIT ? clip(json) : value;
  }
  return clipped;
}

/** Images of a tool result, kept off the event's JSON (a symbol key is not serialized). */
export const TOOL_IMAGES = Symbol('toolImages');

export interface RawToolImage {
  mediaType: ToolImage['mediaType'];
  /** Decoded bytes. */
  data: Buffer;
}

/** At most this many images per tool result, each up to this size. */
export const TOOL_IMAGE_LIMIT = 4;
export const TOOL_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

const imageBlockSchema = z.looseObject({
  type: z.literal('image'),
  source: z.looseObject({
    type: z.literal('base64'),
    media_type: z.enum(TOOL_IMAGE_TYPES),
    data: z.string(),
  }),
});

function toolResultImages(content: unknown): RawToolImage[] {
  if (!Array.isArray(content)) return [];
  const images: RawToolImage[] = [];
  for (const part of content) {
    const parsed = imageBlockSchema.safeParse(part);
    if (!parsed.success || images.length >= TOOL_IMAGE_LIMIT) continue;
    const { media_type: mediaType, data } = parsed.data.source;
    if ((data.length * 3) / 4 > TOOL_IMAGE_MAX_BYTES + 3) continue;
    const bytes = Buffer.from(data, 'base64');
    if (bytes.length > 0 && bytes.length <= TOOL_IMAGE_MAX_BYTES)
      images.push({ mediaType, data: bytes });
  }
  return images;
}

/** The images the parser attached to a tool_result event (empty for any other). */
export function toolImagesOf(event: StreamEvent): RawToolImage[] {
  return (event as { [TOOL_IMAGES]?: RawToolImage[] })[TOOL_IMAGES] ?? [];
}

function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part: unknown) =>
        typeof part === 'object' && part !== null && 'text' in part && typeof part.text === 'string'
          ? part.text
          : '',
      )
      .filter((text) => text !== '')
      .join('\n');
  }
  return '';
}

const SANDBOX_FAILURE =
  /bwrap: (No permissions to create a new namespace|Failed to make \/ slave|Can't mount proc|Creating new namespace failed)/;

// ---- Parser ----

export interface ParserWarning {
  line: number;
  reason: string;
}

/**
 * Turns stream-json lines of one `claude -p` turn into StreamEvents. Stateful per turn:
 * create a new parser for every process.
 */
export class StreamParser {
  private lineNumber = 0;
  private readonly messagesWithDeltas = new Set<string>();
  private readonly toolInputs = new Map<string, { name: string; input: Record<string, unknown> }>();
  private readonly deniedToolUses = new Set<string>();
  private sandboxReported = false;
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
      this.warn('invalid JSON');
      return [];
    }
    const line = lineSchema.safeParse(json);
    if (!line.success) {
      this.warn('line without a type');
      return [];
    }

    try {
      return this.dispatch(line.data.type, line.data.subtype, json);
    } catch (error) {
      this.warn(error instanceof z.ZodError ? `unexpected ${line.data.type} shape` : String(error));
      return [];
    }
  }

  private dispatch(type: string, subtype: string | undefined, json: unknown): StreamEvent[] {
    switch (type) {
      case 'system':
        return this.system(subtype, json);
      case 'stream_event':
        return this.streamEvent(json);
      case 'assistant':
        return this.assistant(json);
      case 'user':
        return this.user(json);
      case 'rate_limit_event':
        return this.rateLimit(json);
      case 'result':
        return this.result(json);
      default:
        return [];
    }
  }

  private system(subtype: string | undefined, json: unknown): StreamEvent[] {
    switch (subtype) {
      case 'init': {
        const init = initSchema.parse(json);
        return [
          {
            type: 'session_init',
            claudeSessionId: init.session_id,
            model: init.model,
            cwd: init.cwd,
            claudeCodeVersion: init.claude_code_version,
            permissionMode: init.permissionMode,
            sandboxEnabled: init.sandbox_enabled,
            apiKeySource: init.apiKeySource,
            ...(init.mcp_servers
              ? {
                  mcpServers: init.mcp_servers.map(({ name, status }) => ({ name, status })),
                }
              : {}),
          },
        ];
      }
      case 'permission_denied': {
        const denied = permissionDeniedSchema.parse(json);
        return this.denial(denied.tool_use_id, denied.tool_name, denied.message);
      }
      case 'api_retry': {
        const retry = apiRetrySchema.parse(json);
        return [
          {
            type: 'api_retry',
            attempt: retry.attempt,
            maxRetries: retry.max_retries,
            retryDelayMs: retry.retry_delay_ms,
            errorStatus: retry.error_status,
            error:
              typeof retry.error === 'string' ? retry.error : JSON.stringify(retry.error ?? null),
          },
        ];
      }
      default:
        return [];
    }
  }

  private streamEvent(json: unknown): StreamEvent[] {
    const line = streamEventLineSchema.parse(json);
    const { event } = line;
    if (
      event.type === 'content_block_delta' &&
      event.delta?.type === 'text_delta' &&
      typeof event.delta.text === 'string' &&
      event.delta.text !== ''
    ) {
      const messageId = line.api_message_id ?? '';
      this.messagesWithDeltas.add(messageId);
      return [{ type: 'text_delta', messageId, text: event.delta.text }];
    }
    return [];
  }

  private assistant(json: unknown): StreamEvent[] {
    const { message } = assistantSchema.parse(json);
    const events: StreamEvent[] = [];
    for (const block of message.content) {
      const text = textBlockSchema.safeParse(block);
      if (text.success) {
        // Without --include-partial-messages the full text only arrives here.
        if (!this.messagesWithDeltas.has(message.id) && text.data.text !== '') {
          events.push({ type: 'text_delta', messageId: message.id, text: text.data.text });
        }
        continue;
      }
      const tool = toolUseBlockSchema.safeParse(block);
      if (tool.success) {
        const { id, name, input } = tool.data;
        this.toolInputs.set(id, { name, input });
        events.push({
          type: 'tool_use',
          toolUseId: id,
          name,
          input: clipToolInput(input),
          summary: summarizeToolInput(name, input),
        });
      }
    }
    return events;
  }

  private user(json: unknown): StreamEvent[] {
    const { message } = userSchema.parse(json);
    if (typeof message.content === 'string') return [];
    const events: StreamEvent[] = [];
    for (const block of message.content) {
      const parsed = toolResultBlockSchema.safeParse(block);
      if (!parsed.success) continue;
      const { tool_use_id: toolUseId, is_error: isError = false, content } = parsed.data;
      const output = toolResultText(content);
      const event: StreamEvent = {
        type: 'tool_result',
        toolUseId,
        isError,
        output: output.slice(0, TOOL_OUTPUT_LIMIT),
        truncated: output.length > TOOL_OUTPUT_LIMIT,
      };
      const images = toolResultImages(content);
      if (images.length > 0) Object.assign(event, { [TOOL_IMAGES]: images });
      events.push(event);
      const sandbox = isError ? SANDBOX_FAILURE.exec(output) : null;
      if (sandbox && !this.sandboxReported) {
        this.sandboxReported = true;
        events.push({ type: 'sandbox_unavailable', toolUseId, detail: sandbox[0] });
      }
    }
    return events;
  }

  private rateLimit(json: unknown): StreamEvent[] {
    const info = rateLimitSchema.parse(json).rate_limit_info;
    return [
      {
        type: 'rate_limit',
        status: info.status,
        rateLimitType: info.rateLimitType ?? null,
        resetsAt: info.resetsAt ?? null,
        utilization: info.unifiedWindows?.five_hour?.utilization ?? null,
        windows: {
          fiveHour: usageWindow(info.unifiedWindows?.five_hour),
          sevenDay: usageWindow(info.unifiedWindows?.seven_day),
        },
      },
    ];
  }

  private result(json: unknown): StreamEvent[] {
    const result = resultSchema.parse(json);
    const events: StreamEvent[] = [];
    // Older CLIs report denials only here; skip the ones already sent from system lines.
    for (const denial of result.permission_denials) {
      this.toolInputs.set(denial.tool_use_id, { name: denial.tool_name, input: denial.tool_input });
      events.push(...this.denial(denial.tool_use_id, denial.tool_name, ''));
    }
    const usage = result.usage ?? {};
    events.push({
      type: 'turn_result',
      claudeSessionId: result.session_id,
      subtype: result.subtype,
      isError: result.is_error,
      result: result.result,
      durationMs: result.duration_ms ?? null,
      numTurns: result.num_turns ?? null,
      costUsd: result.total_cost_usd ?? null,
      usage: {
        inputTokens: usage.input_tokens ?? 0,
        outputTokens: usage.output_tokens ?? 0,
        cacheReadInputTokens: usage.cache_read_input_tokens ?? 0,
        cacheCreationInputTokens: usage.cache_creation_input_tokens ?? 0,
      },
      permissionDenials: result.permission_denials.length,
    });
    return events;
  }

  private denial(toolUseId: string, toolName: string, message: string): StreamEvent[] {
    if (this.deniedToolUses.has(toolUseId)) return [];
    this.deniedToolUses.add(toolUseId);
    const input = this.toolInputs.get(toolUseId)?.input ?? {};
    const summary = summarizeToolInput(toolName, input);
    return [
      {
        type: 'permission_denied',
        toolUseId,
        toolName,
        summary,
        message: message || `Permission to use ${toolName} with ${summary} has been denied.`,
      },
    ];
  }

  private warn(reason: string): void {
    this.warnings.push({ line: this.lineNumber, reason });
  }
}

/** Splits a byte stream into lines; keeps an incomplete tail until the next chunk. */
export class LineBuffer {
  private tail = '';
  private readonly decoder = new TextDecoder('utf-8');

  push(chunk: Uint8Array | string): string[] {
    this.tail += typeof chunk === 'string' ? chunk : this.decoder.decode(chunk, { stream: true });
    const parts = this.tail.split(/\r?\n/);
    this.tail = parts.pop() ?? '';
    return parts;
  }

  /** Remaining text at end of stream (a last line without newline). */
  flush(): string[] {
    const rest = this.tail + this.decoder.decode();
    this.tail = '';
    return rest.trim() === '' ? [] : [rest];
  }
}
