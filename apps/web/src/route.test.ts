import { describe, expect, it } from 'vitest';
import { parseRoute, routeHash, type Route } from './route.js';

describe('PWA routes', () => {
  it.each<[string, Route]>([
    ['', { name: 'projects' }],
    ['#/', { name: 'projects' }],
    ['#/p/abc', { name: 'project', projectId: 'abc', tab: 'chat' }],
    ['#/p/abc/changes', { name: 'project', projectId: 'abc', tab: 'changes' }],
    ['#/p/abc/preview', { name: 'project', projectId: 'abc', tab: 'preview' }],
    ['#/p/abc/files', { name: 'project', projectId: 'abc', tab: 'files' }],
    [
      '#/p/abc/files/src%2Fa%20b.ts',
      { name: 'project', projectId: 'abc', tab: 'files', file: 'src/a b.ts' },
    ],
    ['#/p/abc/files/%E0%A4%A', { name: 'project', projectId: 'abc', tab: 'files' }],
    ['#/p/abc/otra', { name: 'project', projectId: 'abc', tab: 'chat' }],
    ['#/p/a%20b', { name: 'project', projectId: 'a b', tab: 'chat' }],
    ['#/p/%E0%A4%A', { name: 'projects' }],
    ['#/cualquier/cosa', { name: 'projects' }],
    ['#/new', { name: 'new' }],
    ['#/new/x', { name: 'projects' }],
  ])('parses %j', (hash, route) => {
    expect(parseRoute(hash)).toEqual(route);
  });

  it('round-trips', () => {
    const route: Route = { name: 'project', projectId: 'x/y', tab: 'preview' };
    expect(parseRoute(routeHash(route))).toEqual(route);
    const file: Route = { name: 'project', projectId: 'x', tab: 'files', file: 'a/ñ #1%.md' };
    expect(parseRoute(routeHash(file))).toEqual(file);
    expect(routeHash({ name: 'projects' })).toBe('#/');
    expect(parseRoute(routeHash({ name: 'new' }))).toEqual({ name: 'new' });
  });
});
