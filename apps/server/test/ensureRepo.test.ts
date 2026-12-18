import { describe, expect, it, vi } from 'vitest';
import { verifyOrCreateRepo } from '../src/credentials/ensureRepo.js';
import { GitHubError, type GitHubRepo, type NewRepo } from '../src/credentials/github.js';

const TOKEN = 'github_pat_11ENSUREREPO00000000000';
const repo = (owner: string, name = 'nuevo'): GitHubRepo => ({
  owner,
  name,
  cloneUrl: `https://github.com/${owner}/${name}.git`,
});
const access = { defaultBranch: 'main', private: true };
const notFound = () => new GitHubError('repo_not_found', 'not found');

/** A GitHub where the repo shows up `after` checks after it was created. */
function fakeGithub(options: { exists?: boolean; showsAfter?: number; login?: string } = {}) {
  const calls: string[] = [];
  const created: NewRepo[] = [];
  let exists = options.exists ?? false;
  let checksSinceCreate = 0;
  const github = {
    verifyPushAccess: async (target: GitHubRepo, token: string) => {
      calls.push(`verify ${target.owner}/${target.name} ${token === TOKEN}`);
      if (!exists) throw notFound();
      if (created.length > 0 && checksSinceCreate++ < (options.showsAfter ?? 0)) throw notFound();
      return access;
    },
    account: async () => {
      calls.push('account');
      return { login: options.login ?? 'acme', expiresAt: null };
    },
    createRepo: async (
      _token: string,
      repoInput: (typeof created)[number] & { description?: string | undefined },
    ) => {
      calls.push('create');
      created.push(repoInput);
      exists = true;
      return { fullName: 'x/y', url: 'u', private: repoInput.private, description: null };
    },
  };
  return { github, calls, created };
}

describe('verifyOrCreateRepo (F21)', () => {
  it('never creates a repo that was not asked for', async () => {
    const { github, calls } = fakeGithub();
    await expect(verifyOrCreateRepo(github, repo('acme'), TOKEN, undefined)).rejects.toMatchObject({
      code: 'repo_not_found',
    });
    expect(calls).toEqual(['verify acme/nuevo true']);
  });

  it('an existing repo is only checked', async () => {
    const { github, calls, created } = fakeGithub({ exists: true });
    expect(await verifyOrCreateRepo(github, repo('acme'), TOKEN, { private: true })).toEqual(
      access,
    );
    expect(created).toEqual([]);
    expect(calls).toEqual(['verify acme/nuevo true']);
  });

  it("creates it in the token's account when the link names that account, private by default", async () => {
    const { github, created } = fakeGithub({ login: 'Acme' });
    await verifyOrCreateRepo(github, repo('acme'), TOKEN, {}, { sleep: async () => undefined });
    expect(created).toEqual([{ org: null, name: 'nuevo', private: true, description: undefined }]);
  });

  it('creates it in the organization the link names, public when asked, with its description', async () => {
    const { github, created } = fakeGithub({ login: 'ana' });
    await verifyOrCreateRepo(
      github,
      repo('acme-org'),
      TOKEN,
      { private: false, description: 'Mi tienda' },
      { sleep: async () => undefined },
    );
    expect(created).toEqual([
      { org: 'acme-org', name: 'nuevo', private: false, description: 'Mi tienda' },
    ]);
  });

  it('waits for GitHub to show the new repo, and gives up if it never does', async () => {
    const sleep = vi.fn(async () => undefined);
    const slow = fakeGithub({ showsAfter: 2 });
    expect(await verifyOrCreateRepo(slow.github, repo('acme'), TOKEN, {}, { sleep })).toEqual(
      access,
    );
    expect(sleep).toHaveBeenCalledTimes(2);

    const never = fakeGithub({ showsAfter: 99 });
    sleep.mockClear();
    await expect(
      verifyOrCreateRepo(never.github, repo('acme'), TOKEN, {}, { sleep }),
    ).rejects.toMatchObject({ code: 'repo_not_found' });
    expect(sleep).toHaveBeenCalledTimes(4);
  });

  it('does not create anything for another failure, and passes on what GitHub refuses', async () => {
    const { github, calls } = fakeGithub();
    github.verifyPushAccess = async () => {
      throw new GitHubError('invalid_token', 'bad');
    };
    await expect(verifyOrCreateRepo(github, repo('acme'), TOKEN, {})).rejects.toMatchObject({
      code: 'invalid_token',
    });
    expect(calls).not.toContain('create');

    const refused = fakeGithub();
    refused.github.createRepo = async () => {
      throw new GitHubError('repo_name_rejected', 'exists');
    };
    await expect(verifyOrCreateRepo(refused.github, repo('acme'), TOKEN, {})).rejects.toMatchObject(
      {
        code: 'repo_name_rejected',
      },
    );
  });

  it('says so when this server cannot create repositories', async () => {
    const plain = { verifyPushAccess: async () => Promise.reject(notFound()) };
    await expect(verifyOrCreateRepo(plain, repo('acme'), TOKEN, {})).rejects.toMatchObject({
      code: 'github_unavailable',
    });
  });
});
