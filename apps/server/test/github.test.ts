import { describe, expect, it } from 'vitest';
import { createGitHubClient, GitHubError, parseGitHubRepoUrl } from '../src/credentials/github.js';

const TOKEN = 'github_pat_11AAAAAAAAAAAAAAAAAAAAAA';
const repo = parseGitHubRepoUrl('https://github.com/acme/web-app');

type Route = { status: number; body?: unknown } | Error;

/** Fake fetch: first call = REST API, second = receive-pack probe. */
function fakeFetch(api: Route, probe: Route = { status: 200 }) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    const route = url.startsWith('https://api.github.com/') ? api : probe;
    if (route instanceof Error) throw route;
    return new Response(route.body === undefined ? null : JSON.stringify(route.body), {
      status: route.status,
    });
  }) as typeof fetch;
  return { impl, calls };
}

const writable = { default_branch: 'main', private: true, permissions: { push: true } };

async function codeOf(promise: Promise<unknown>): Promise<string> {
  const error: unknown = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(error instanceof GitHubError)) throw new Error('expected GitHubError');
  return error.code;
}

describe('parseGitHubRepoUrl', () => {
  it.each([
    'https://github.com/acme/web-app',
    'https://github.com/acme/web-app.git',
    'https://github.com/acme/web-app/',
    '  https://github.com/acme/web-app  ',
  ])('accepts %j', (url) => {
    expect(parseGitHubRepoUrl(url)).toEqual({
      owner: 'acme',
      name: 'web-app',
      cloneUrl: 'https://github.com/acme/web-app.git',
    });
  });

  it.each([
    'git@github.com:acme/web-app.git',
    'http://github.com/acme/web-app',
    'https://gitlab.com/acme/web-app',
    'https://token@github.com/acme/web-app',
    'https://user:pass@github.com/acme/web-app',
    'https://github.com/acme',
    'https://github.com/acme/web-app/tree/main',
    'https://github.com.evil.com/acme/web-app',
    'https://github.com/acme/..',
    'https://github.com/acme/web app',
    'file:///etc/passwd',
  ])('rejects %j', (url) => {
    expect(() => parseGitHubRepoUrl(url)).toThrow(GitHubError);
  });
});

describe('verifyPushAccess', () => {
  it('passes with a writable repo and a token that can push', async () => {
    const { impl, calls } = fakeFetch({ status: 200, body: writable });
    await expect(createGitHubClient(impl).verifyPushAccess(repo, TOKEN)).resolves.toEqual({
      defaultBranch: 'main',
      private: true,
    });
    expect(calls.map((c) => c.url)).toEqual([
      'https://api.github.com/repos/acme/web-app',
      'https://github.com/acme/web-app.git/info/refs?service=git-receive-pack',
    ]);
    expect(calls[0]?.headers['Authorization']).toBe(`Bearer ${TOKEN}`);
    expect(calls[1]?.headers['Authorization']).toBe(
      `Basic ${Buffer.from(`x-access-token:${TOKEN}`).toString('base64')}`,
    );
  });

  it.each<[string, Route, Route, string]>([
    ['invalid token', { status: 401 }, { status: 200 }, 'invalid_token'],
    ['missing repo', { status: 404 }, { status: 200 }, 'repo_not_found'],
    ['forbidden repo', { status: 403 }, { status: 200 }, 'repo_not_found'],
    [
      'user without push',
      { status: 200, body: { ...writable, permissions: { push: false } } },
      { status: 200 },
      'no_push_permission',
    ],
    [
      'read-only fine-grained token',
      { status: 200, body: writable },
      { status: 403 },
      'no_push_permission',
    ],
    ['probe unauthorized', { status: 200, body: writable }, { status: 401 }, 'no_push_permission'],
    ['GitHub down', { status: 503 }, { status: 200 }, 'github_unavailable'],
    ['network error', new Error('ECONNRESET'), { status: 200 }, 'github_unavailable'],
    [
      'probe network error',
      { status: 200, body: writable },
      new Error('ECONNRESET'),
      'github_unavailable',
    ],
  ])('fails on %s', async (_name, api, probe, code) => {
    const { impl } = fakeFetch(api, probe);
    expect(await codeOf(createGitHubClient(impl).verifyPushAccess(repo, TOKEN))).toBe(code);
  });

  it('never puts the token in error messages', async () => {
    const { impl } = fakeFetch({ status: 401 });
    const error = await createGitHubClient(impl)
      .verifyPushAccess(repo, TOKEN)
      .catch((e: unknown) => e);
    expect(String(error)).not.toContain(TOKEN);
  });
});
