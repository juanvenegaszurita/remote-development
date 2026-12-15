import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const key = randomBytes(32);
const PASSWORD = 'una-clave-bien-larga';

describe('loadConfig', () => {
  it('applies defaults, also for empty variables from docker compose', () => {
    const config = loadConfig({
      MASTER_KEY: key.toString('base64'),
      APP_PASSWORD: PASSWORD,
      CF_ACCESS_AUD: '',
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

  it('reads CLAUDE_TOKEN_EXPIRES_AT as a real YYYY-MM-DD date', () => {
    const base = { MASTER_KEY: key.toString('base64'), APP_PASSWORD: PASSWORD };
    expect(loadConfig(base).claudeTokenExpiresAt).toBeUndefined();
    expect(
      loadConfig({ ...base, CLAUDE_TOKEN_EXPIRES_AT: '' }).claudeTokenExpiresAt,
    ).toBeUndefined();
    expect(
      loadConfig({ ...base, CLAUDE_TOKEN_EXPIRES_AT: '2027-12-01' }).claudeTokenExpiresAt,
    ).toBe('2027-12-01');
    expect(() => loadConfig({ ...base, CLAUDE_TOKEN_EXPIRES_AT: '01/12/2027' })).toThrow();
    expect(() => loadConfig({ ...base, CLAUDE_TOKEN_EXPIRES_AT: '2027-02-30' })).toThrow();
  });

  it('reads explicit values', () => {
    const config = loadConfig({
      MASTER_KEY: key.toString('hex'),
      APP_PASSWORD: PASSWORD,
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
    ['missing', { APP_PASSWORD: PASSWORD }],
    ['empty', { MASTER_KEY: '', APP_PASSWORD: PASSWORD }],
    ['not 32 bytes', { MASTER_KEY: 'short', APP_PASSWORD: PASSWORD }],
  ])('refuses to start with MASTER_KEY %s', (_name, env) => {
    expect(() => loadConfig(env)).toThrow(/MASTER_KEY/);
  });

  it('keeps the access layers that are set', () => {
    const base = { MASTER_KEY: key.toString('base64') };
    expect(loadConfig({ ...base, APP_PASSWORD: PASSWORD }).access).toEqual({ password: PASSWORD });
    expect(
      loadConfig({
        ...base,
        CF_ACCESS_AUD: 'aud-tag',
        CF_ACCESS_TEAM_DOMAIN: 'equipo.cloudflareaccess.com',
      }).access,
    ).toEqual({
      cloudflare: { audience: 'aud-tag', teamDomain: 'equipo.cloudflareaccess.com' },
    });
  });

  it('reads Google sign-in and the admins', () => {
    const config = loadConfig({
      MASTER_KEY: key.toString('base64'),
      GOOGLE_CLIENT_ID: 'cliente.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'secreto',
      PUBLIC_URL: 'https://devpod.example.com/',
      ADMIN_EMAILS: ' Yo@Example.com , otra@example.com,',
    });
    expect(config.access.google).toEqual({
      clientId: 'cliente.apps.googleusercontent.com',
      clientSecret: 'secreto',
      redirectUri: 'https://devpod.example.com/api/auth/google/callback',
    });
    expect(config.adminEmails).toEqual(['yo@example.com', 'otra@example.com']);
  });

  it.each([
    ['no access layer', {}, /APP_PASSWORD, GOOGLE_CLIENT_ID or CF_ACCESS_AUD/],
    [
      'empty access variables',
      { APP_PASSWORD: '', CF_ACCESS_AUD: ' ' },
      /APP_PASSWORD, GOOGLE_CLIENT_ID or CF_ACCESS_AUD/,
    ],
    ['a short password', { APP_PASSWORD: 'corta' }, /at least 12/],
    ['an AUD without team domain', { CF_ACCESS_AUD: 'aud-tag' }, /CF_ACCESS_TEAM_DOMAIN/],
    ['a Google id without secret', { GOOGLE_CLIENT_ID: 'id' }, /GOOGLE_CLIENT_SECRET/],
    [
      'Google without PUBLIC_URL',
      { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 's', ADMIN_EMAILS: 'a@b.co' },
      /PUBLIC_URL/,
    ],
    [
      'Google without anyone to get in',
      { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 's', PUBLIC_URL: 'https://d.example.com' },
      /ADMIN_EMAILS/,
    ],
    [
      'a bad admin email',
      { APP_PASSWORD: 'clave-larga-de-prueba', ADMIN_EMAILS: 'yo@example.com, no-es-correo' },
      /ADMIN_EMAILS/,
    ],
  ])('refuses to start with %s', (_name, env, error) => {
    expect(() => loadConfig({ MASTER_KEY: key.toString('base64'), ...env })).toThrow(error);
  });

  it('rejects an invalid port', () => {
    expect(() =>
      loadConfig({ MASTER_KEY: key.toString('base64'), APP_PASSWORD: PASSWORD, PORT: 'abc' }),
    ).toThrow();
  });
});
