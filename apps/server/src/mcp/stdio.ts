import type { Readable, Writable } from 'node:stream';

/**
 * A minimal MCP server over stdio (newline-delimited JSON-RPC 2.0): initialize, ping,
 * tools/list and tools/call. Enough for the tools DevPod gives Claude (F7).
 */
export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Text for Claude; a thrown error becomes an isError result with its message. */
  run(args: Record<string, unknown>): Promise<string>;
}

interface Request {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export function serveMcp(
  info: { name: string; version: string },
  tools: readonly McpTool[],
  io: { input: Readable; output: Writable } = { input: process.stdin, output: process.stdout },
): Promise<void> {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const send = (message: object): void => {
    io.output.write(`${JSON.stringify(message)}\n`);
  };
  const reply = (id: Request['id'], result: object): void => send({ jsonrpc: '2.0', id, result });
  const fail = (id: Request['id'], code: number, message: string): void =>
    send({ jsonrpc: '2.0', id, error: { code, message } });

  async function handle(request: Request): Promise<void> {
    const { id, method, params = {} } = request;
    // Notifications (no id) need no answer.
    if (id === undefined || id === null) return;
    switch (method) {
      case 'initialize':
        return reply(id, {
          protocolVersion:
            typeof params['protocolVersion'] === 'string'
              ? params['protocolVersion']
              : '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: info,
        });
      case 'ping':
        return reply(id, {});
      case 'tools/list':
        return reply(id, {
          tools: tools.map(({ name, description, inputSchema }) => ({
            name,
            description,
            inputSchema,
          })),
        });
      case 'tools/call': {
        const tool = byName.get(String(params['name']));
        if (!tool) return fail(id, -32602, `unknown tool ${String(params['name'])}`);
        const args = (params['arguments'] ?? {}) as Record<string, unknown>;
        try {
          const text = await tool.run(args);
          return reply(id, { content: [{ type: 'text', text }] });
        } catch (error) {
          return reply(id, {
            content: [
              { type: 'text', text: error instanceof Error ? error.message : String(error) },
            ],
            isError: true,
          });
        }
      }
      default:
        return fail(id, -32601, `method not found: ${String(method)}`);
    }
  }

  return new Promise((resolve) => {
    let buffer = '';
    io.input.setEncoding('utf8');
    io.input.on('data', (chunk: string) => {
      buffer += chunk;
      let index: number;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (line === '') continue;
        let request: Request;
        try {
          request = JSON.parse(line) as Request;
        } catch {
          fail(null, -32700, 'parse error');
          continue;
        }
        void handle(request);
      }
    });
    io.input.on('end', () => resolve());
  });
}

/** Reads a string argument, or fails with a message Claude can act on. */
export function stringArg(
  args: Record<string, unknown>,
  name: string,
  required = true,
): string | undefined {
  const value = args[name];
  if (value === undefined || value === null) {
    if (required) throw new Error(`missing argument ${name}`);
    return undefined;
  }
  if (typeof value !== 'string') throw new Error(`argument ${name} must be a string`);
  return value;
}
