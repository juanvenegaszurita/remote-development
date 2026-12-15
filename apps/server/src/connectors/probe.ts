import { spawn } from 'node:child_process';
import type { ConnectorProbe } from '@devpod/shared';
import type { McpServerConfig } from './store.js';

/**
 * "Probar" of a connector (F12): connects to its MCP server as Claude Code would
 * (initialize, then tools/list) and says whether it answered and with which tools.
 * Messages are in Spanish for the UI and never carry a secret, a URL or the server output.
 */

export const PROTOCOL_VERSION = '2025-06-18';
const CLIENT_INFO = { name: 'devpod', version: '1.0.0' };
const HTTP_TIMEOUT_MS = 15_000;
/** A local command may download its package the first time (uvx, npx). */
const STDIO_TIMEOUT_MS = 60_000;

interface JsonRpcResponse {
  id?: unknown;
  result?: unknown;
  error?: { code?: unknown; message?: unknown };
}

const initialize = (id: number) => ({
  jsonrpc: '2.0',
  id,
  method: 'initialize',
  params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: CLIENT_INFO },
});
const initialized = { jsonrpc: '2.0', method: 'notifications/initialized' };
const listTools = (id: number) => ({ jsonrpc: '2.0', id, method: 'tools/list', params: {} });

function toolNames(result: unknown): string[] {
  const tools = (result as { tools?: unknown } | null)?.tools;
  if (!Array.isArray(tools)) return [];
  return tools
    .map((tool) => (tool as { name?: unknown } | null)?.name)
    .filter((name): name is string => typeof name === 'string')
    .slice(0, 200);
}

const okProbe = (tools: string[]): ConnectorProbe => ({
  ok: true,
  tools,
  message:
    tools.length === 1
      ? 'Conectado: ofrece 1 herramienta.'
      : `Conectado: ofrece ${tools.length} herramientas.`,
});
const failed = (message: string): ConnectorProbe => ({ ok: false, tools: [], message });

/** The JSON-RPC answer with this id, from a JSON body or an event stream. */
export function findResponse(
  body: string,
  contentType: string,
  id: number,
): JsonRpcResponse | null {
  const candidates: string[] = contentType.includes('text/event-stream')
    ? body
        .split(/\r?\n\r?\n/)
        .map((event) =>
          event
            .split(/\r?\n/)
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trimStart())
            .join('\n'),
        )
        .filter((data) => data !== '')
    : [body];
  for (const candidate of candidates) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      continue;
    }
    for (const message of Array.isArray(parsed) ? parsed : [parsed]) {
      if ((message as JsonRpcResponse | null)?.id === id) return message as JsonRpcResponse;
    }
  }
  return null;
}

export interface ProbeOptions {
  fetch?: typeof fetch;
  /** Environment for a local command (no server secrets). */
  env?: NodeJS.ProcessEnv;
  httpTimeoutMs?: number;
  stdioTimeoutMs?: number;
  /**
   * A read-only tool call that proves the credentials work, for servers that only use
   * them on a call (the email server lists its tools with any password).
   */
  check?: ProbeCheck;
}

export interface ProbeCheck {
  tool: string;
  arguments: Record<string, unknown>;
  /** In Spanish: what to tell when the call fails or the service rejects the credentials. */
  failure: string;
}

const callTool = (id: number, check: ProbeCheck) => ({
  jsonrpc: '2.0',
  id,
  method: 'tools/call',
  params: { name: check.tool, arguments: check.arguments },
});

/** True when a tools/call answer is a success. */
const callWorked = (answer: JsonRpcResponse | null): boolean =>
  answer !== null &&
  !answer.error &&
  typeof answer.result === 'object' &&
  answer.result !== null &&
  (answer.result as { isError?: unknown }).isError !== true;

async function probeHttp(
  server: Extract<McpServerConfig, { type: 'http' }>,
  options: ProbeOptions,
): Promise<ConnectorProbe> {
  const doFetch = options.fetch ?? fetch;
  const signal = AbortSignal.timeout(options.httpTimeoutMs ?? HTTP_TIMEOUT_MS);
  let sessionId: string | null = null;
  const post = async (message: object) => {
    const response = await doFetch(server.url, {
      method: 'POST',
      headers: {
        ...server.headers,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': PROTOCOL_VERSION,
        ...(sessionId === null ? {} : { 'mcp-session-id': sessionId }),
      },
      body: JSON.stringify(message),
      redirect: 'error',
      signal,
    });
    return { response, body: await response.text() };
  };
  try {
    const init = await post(initialize(1));
    if (init.response.status === 401 || init.response.status === 403) {
      return failed(
        options.check?.failure ?? `El servicio rechazó las credenciales (${init.response.status}).`,
      );
    }
    if (!init.response.ok) {
      return failed(`El servicio respondió ${init.response.status}.`);
    }
    const answer = findResponse(init.body, init.response.headers.get('content-type') ?? '', 1);
    if (!answer || answer.error || !answer.result) {
      return failed('El servicio respondió, pero no como un servidor MCP.');
    }
    sessionId = init.response.headers.get('mcp-session-id');
    await post(initialized);
    const list = await post(listTools(2));
    if (!list.response.ok)
      return failed(`El servicio respondió ${list.response.status} al listar herramientas.`);
    const tools = findResponse(list.body, list.response.headers.get('content-type') ?? '', 2);
    if (options.check) {
      const call = await post(callTool(3, options.check));
      const answer = call.response.ok
        ? findResponse(call.body, call.response.headers.get('content-type') ?? '', 3)
        : null;
      if (!callWorked(answer)) return failed(options.check.failure);
    }
    return okProbe(toolNames(tools?.result));
  } catch (error) {
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      return failed('El servicio no respondió a tiempo.');
    }
    return failed('No se pudo conectar con el servicio.');
  }
}

function probeStdio(
  server: Extract<McpServerConfig, { type: 'stdio' }>,
  options: ProbeOptions,
): Promise<ConnectorProbe> {
  return new Promise((resolve) => {
    const child = spawn(server.command, server.args, {
      env: { ...(options.env ?? {}), ...server.env },
      stdio: ['pipe', 'pipe', 'ignore'],
      // Own group: whatever it starts is stopped with it.
      detached: true,
    });
    let settled = false;
    let buffer = '';
    let tools: string[] = [];
    const finish = (probe: ConnectorProbe): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
      resolve(probe);
    };
    const timer = setTimeout(
      () => finish(failed('El comando no respondió a tiempo.')),
      options.stdioTimeoutMs ?? STDIO_TIMEOUT_MS,
    );
    const write = (message: object): void => {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    };
    child.on('error', (error: NodeJS.ErrnoException) => {
      finish(
        failed(
          error.code === 'ENOENT'
            ? 'No se encontró el comando en el pod.'
            : 'No se pudo iniciar el comando.',
        ),
      );
    });
    child.on('exit', (code) => {
      finish(failed(`El comando terminó (código ${code ?? 'sin código'}) antes de responder.`));
    });
    child.stdin.on('error', () => undefined);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      if (buffer.length > 4_000_000) return finish(failed('El comando respondió demasiado.'));
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        let message: JsonRpcResponse;
        try {
          message = JSON.parse(line) as JsonRpcResponse;
        } catch {
          continue;
        }
        if (message.id === 1) {
          if (message.error || !message.result) {
            return finish(failed('El comando respondió, pero no aceptó iniciar la conexión.'));
          }
          write(initialized);
          write(listTools(2));
        } else if (message.id === 2) {
          if (message.error) return finish(failed('El comando no entregó sus herramientas.'));
          tools = toolNames(message.result);
          if (!options.check) return finish(okProbe(tools));
          write(callTool(3, options.check));
        } else if (message.id === 3 && options.check) {
          return finish(callWorked(message) ? okProbe(tools) : failed(options.check.failure));
        }
      }
    });
    write(initialize(1));
  });
}

export function probeMcpServer(
  server: McpServerConfig,
  options: ProbeOptions = {},
): Promise<ConnectorProbe> {
  return server.type === 'http' ? probeHttp(server, options) : probeStdio(server, options);
}
