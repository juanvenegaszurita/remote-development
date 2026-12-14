import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  describeRuntimes,
  findRuntimeRequests,
  installRuntimes,
  parseMiseToml,
  parseToolVersions,
} from '../src/devtools/runtimes.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'devpod-runtimes-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('runtime files', () => {
  it('reads .tool-versions: first version of each line, comments ignored', () => {
    expect(parseToolVersions('# tools\nnode 20.11.0 18\npython   3.12 # main\n\nbad\n')).toEqual([
      { tool: 'node', version: '20.11.0' },
      { tool: 'python', version: '3.12' },
    ]);
  });

  it('reads the [tools] table of mise.toml and nothing else', () => {
    const toml = [
      '[env]',
      'NODE = "1"',
      '[tools]',
      'node = "22"',
      "python = ['3.12', '3.11']",
      'go = { version = "1.23", os = ["linux"] }',
      '"java" = "temurin-21" # comment',
      'rust = 1',
      '[tasks.build]',
      'run = "make"',
    ].join('\n');
    expect(parseMiseToml(toml)).toEqual([
      { tool: 'node', version: '22' },
      { tool: 'python', version: '3.12' },
      { tool: 'go', version: '1.23' },
      { tool: 'java', version: 'temurin-21' },
    ]);
  });

  it('finds requests at the root and in repo folders, and skips what DevPod will not install', () => {
    writeFileSync(join(dir, '.tool-versions'), 'node 20\nruby 3.3\n');
    mkdirSync(join(dir, 'api'));
    writeFileSync(join(dir, 'api', 'mise.toml'), '[tools]\npython = "3.12"\nnode = "20"\n');
    mkdirSync(join(dir, 'web'));
    writeFileSync(join(dir, 'web', '.tool-versions'), 'node $(touch /tmp/x)\n');
    mkdirSync(join(dir, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(dir, 'node_modules', 'mise.toml'), '[tools]\ngo = "1.22"\n');
    // A link could point outside the project: it is not read.
    const outside = join(dir, '..', `${dir.split('/').pop()}-outside.toml`);
    writeFileSync(outside, '[tools]\ndeno = "2"\n');
    mkdirSync(join(dir, 'docs'));
    symlinkSync(outside, join(dir, 'docs', 'mise.toml'));
    try {
      const { requests, skipped } = findRuntimeRequests(dir);
      expect(requests).toEqual([
        { tool: 'node', version: '20', file: '.tool-versions' },
        { tool: 'python', version: '3.12', file: 'api/mise.toml' },
      ]);
      expect(skipped.map((s) => `${s.tool}@${s.version}: ${s.reason}`)).toEqual([
        'ruby@3.3: DevPod does not install this tool',
        'node@$(touch: invalid version',
      ]);
    } finally {
      rmSync(outside, { force: true });
    }
  });

  it('explains to Claude what was installed and what was skipped', () => {
    const text = describeRuntimes(
      [{ tool: 'node', version: '20', file: 'mise.toml' }],
      [
        {
          tool: 'ruby',
          version: '3.3',
          file: '.tool-versions',
          reason: 'DevPod does not install this tool',
        },
      ],
      { ok: true, output: '' },
    );
    expect(text).toContain('Installed: node@20 (mise.toml).');
    expect(text).toContain('Skipped ruby@3.3');
    expect(describeRuntimes([], [], { ok: true, output: '' })).toContain('No runtime versions');
  });
});

describe('installing runtimes', () => {
  it('runs mise install from the data folder, with a clean environment and no global configuration', async () => {
    const record = join(dir, 'call.json');
    const bin = join(dir, 'fake-mise');
    writeFileSync(
      bin,
      `#!/usr/bin/env node\nrequire('fs').writeFileSync(${JSON.stringify(record)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), env: process.env }));\nconsole.log('installed');\n`,
    );
    chmodSync(bin, 0o755);
    const data = join(dir, 'data');
    const result = await installRuntimes(
      [
        { tool: 'node', version: '20', file: 'mise.toml' },
        { tool: 'python', version: '3.12', file: 'mise.toml' },
      ],
      { bin, dataDir: data },
      { env: { PATH: process.env['PATH'], HOME: '/home/dev', MASTER_KEY: 'MUST-NOT-PASS' } },
    );
    expect(result).toEqual({ ok: true, output: 'installed' });
    const call = JSON.parse(readFileSync(record, 'utf8')) as {
      argv: string[];
      cwd: string;
      env: Record<string, string>;
    };
    expect(call.argv).toEqual(['install', 'node@20', 'python@3.12']);
    expect(call.cwd).toBe(data);
    expect(call.env['MISE_DATA_DIR']).toBe(data);
    expect(call.env['MISE_GLOBAL_CONFIG_FILE']).toMatch(/none\.toml$/);
    expect(JSON.stringify(call.env)).not.toContain('MUST-NOT-PASS');
  });

  it('reports a failing install with its output, and nothing to do as success', async () => {
    const bin = join(dir, 'fail-mise');
    writeFileSync(bin, '#!/bin/sh\necho "node@99 not found" >&2\nexit 1\n');
    chmodSync(bin, 0o755);
    const options = { bin, dataDir: join(dir, 'data') };
    const result = await installRuntimes([{ tool: 'node', version: '99', file: 'x' }], options);
    expect(result).toEqual({ ok: false, output: 'node@99 not found' });
    expect(await installRuntimes([], options)).toEqual({ ok: true, output: '' });
    const missing = await installRuntimes([{ tool: 'node', version: '20', file: 'x' }], {
      bin: join(dir, 'no-such-mise'),
      dataDir: join(dir, 'data'),
    });
    expect(missing.ok).toBe(false);
    expect(missing.output).toMatch(/could not run mise/);
  });
});
