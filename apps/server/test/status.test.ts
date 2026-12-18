import { appStatusSchema } from '@devpod/shared';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { Auth } from '../src/auth/index.js';
import type { ProjectService } from '../src/projects/service.js';
import { tokenStatus } from '../src/status/token.js';
import { openAccess } from './helpers/auth.js';

const noProjects: ProjectService = {
  list: () => [],
  get: () => undefined,
  create: () => Promise.reject(new Error('not used')),
  removeFailed: () => Promise.reject(new Error('not used')),
  purge: () => Promise.reject(new Error('not used')),
  remove: () => Promise.reject(new Error('not used')),
  update: () => Promise.reject(new Error('not used')),
  archive: () => {
    throw new Error('not used');
  },
};

describe('tokenStatus', () => {
  const now = new Date('2026-12-13T23:30:00Z');

  it('counts whole UTC days to the expiry day', () => {
    expect(tokenStatus(undefined, now)).toEqual({ expiresAt: null, daysLeft: null });
    expect(tokenStatus('2027-01-12', now).daysLeft).toBe(30);
    expect(tokenStatus('2026-12-14', now).daysLeft).toBe(1);
    expect(tokenStatus('2026-12-13', now).daysLeft).toBe(0);
    expect(tokenStatus('2026-12-01', now).daysLeft).toBe(-12);
  });
});

describe('GET /api/status', () => {
  it('reports the Claude token expiry', async () => {
    const app = buildApp({
      auth: openAccess,
      projects: noProjects,
      status: { claudeTokenExpiresAt: '2027-01-02', now: () => new Date('2026-12-13T08:00:00Z') },
    });
    const res = await app.inject({ method: 'GET', url: '/api/status' });
    expect(res.statusCode).toBe(200);
    expect(appStatusSchema.parse(res.json())).toEqual({
      claudeToken: { expiresAt: '2027-01-02', daysLeft: 20 },
      claudeUsage: null,
    });
  });

  it('works without the variable and stays behind the access layer', async () => {
    const open = buildApp({ auth: openAccess, projects: noProjects });
    expect((await open.inject({ method: 'GET', url: '/api/status' })).json()).toEqual({
      claudeToken: { expiresAt: null, daysLeft: null },
      claudeUsage: null,
    });
    const closed: Auth = { ...openAccess, authenticate: () => Promise.resolve(null) };
    const app = buildApp({ auth: closed, projects: noProjects });
    expect((await app.inject({ method: 'GET', url: '/api/status' })).statusCode).toBe(401);
  });
});
