import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const key = randomBytes(32);

describe('loadConfig', () => {
  it('applies defaults, also for empty variables from docker compose', () => {
    const config = loadConfig({
      MASTER_KEY: key.toString('base64'),
      GIT_AUTHOR_NAME: '',
      GIT_AUTHOR_EMAIL: '  ',
      PORT: '',
    });
    expect(config).toMatchObject({
      port: 3000,
      host: '0.0.0.0',
      databasePath: '/workspace/data/devpod.sqlite',
      projectsRoot: '/workspace/projects',
      gitAuthor: { name: 'DevPod', email: 'devpod@localhost' },
    });
    expect(config.masterKey.equals(key)).toBe(true);
  });

  it('reads explicit values', () => {
    const config = loadConfig({
      MASTER_KEY: key.toString('hex'),
      PORT: '8080',
      GIT_AUTHOR_NAME: 'Ana',
      GIT_AUTHOR_EMAIL: 'ana@example.com',
      PROJECTS_ROOT: '/tmp/p',
    });
    expect(config).toMatchObject({
      port: 8080,
      projectsRoot: '/tmp/p',
      gitAuthor: { name: 'Ana', email: 'ana@example.com' },
    });
  });

  it.each([
    ['missing', {}],
    ['empty', { MASTER_KEY: '' }],
    ['not 32 bytes', { MASTER_KEY: 'short' }],
  ])('refuses to start with MASTER_KEY %s', (_name, env) => {
    expect(() => loadConfig(env)).toThrow(/MASTER_KEY/);
  });

  it('rejects an invalid port', () => {
    expect(() => loadConfig({ MASTER_KEY: key.toString('base64'), PORT: 'abc' })).toThrow();
  });
});
