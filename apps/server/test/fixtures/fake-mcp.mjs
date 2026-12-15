#!/usr/bin/env node
/* global process */
// A tiny stdio MCP server for the connector probe tests (F12). FAKE_MCP_MODE:
//   ok (default)  answers initialize and tools/list with the tools in FAKE_MCP_TOOLS
//   refuse        answers initialize with an error
//   exit          exits at once with code 3
//   silent        never answers
//   badlogin      like ok, but every tools/call answers isError (a refused password)
import readline from 'node:readline';

const mode = process.env['FAKE_MCP_MODE'] ?? 'ok';
if (mode === 'exit') process.exit(3);
const tools = (process.env['FAKE_MCP_TOOLS'] ?? 'search').split(',');
const out = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  if (mode === 'silent') return;
  if (message.method === 'initialize') {
    if (mode === 'refuse') {
      out({ jsonrpc: '2.0', id: message.id, error: { code: -32600, message: 'no' } });
      return;
    }
    out({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        protocolVersion: message.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'fake', version: '1' },
      },
    });
  } else if (message.method === 'tools/call') {
    out({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        content: [{ type: 'text', text: `called ${message.params.name}` }],
        ...(mode === 'badlogin' ? { isError: true } : {}),
      },
    });
  } else if (message.method === 'tools/list') {
    out({
      jsonrpc: '2.0',
      id: message.id,
      result: { tools: tools.map((name) => ({ name, inputSchema: { type: 'object' } })) },
    });
  }
});
