import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { openAccess } from './helpers/auth.js';
import type { ProjectService } from '../src/projects/service.js';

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

describe('health', () => {
  it('answers ok on /api/health', async () => {
    const app = buildApp({ auth: openAccess, projects: noProjects });
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('answers 404 elsewhere', async () => {
    const app = buildApp({ auth: openAccess, projects: noProjects });
    const res = await app.inject({ method: 'GET', url: '/api/nope' });
    expect(res.statusCode).toBe(404);
  });
});
