import { randomBytes } from 'node:crypto';
import BetterSqlite3, { type Database } from 'better-sqlite3';
import { MAIN_REPO_ID, projectDtoSchema } from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Vault } from '../src/credentials/vault.js';
import { migrate } from '../src/db/migrate.js';
import { createProjectPaths } from '../src/projects/paths.js';
import { createRepoStore } from '../src/projects/repos.js';
import { createProjectService } from '../src/projects/service.js';

const vault = new Vault(randomBytes(32));
const PRINCIPAL_TOKEN = 'github_pat_11PRINCIPAL000000000000000';
const WEB_TOKEN = 'github_pat_11WEBTOKEN0000000000000000';
let db: Database;

beforeEach(() => {
  db = new BetterSqlite3(':memory:');
  db.pragma('foreign_keys = ON');
  migrate(db);
  db.prepare(
    `INSERT INTO projects (id, slug, name, repo_url, status, base_commit, coolify_app_uuid)
     VALUES ('p1', 'tienda', 'Tienda', 'https://github.com/acme/api.git', 'ready', 'b0', 'app-api')`,
  ).run();
  const secret = vault.encrypt(PRINCIPAL_TOKEN, 'p1');
  db.prepare(
    'INSERT INTO credentials (id, project_id, ciphertext, iv, auth_tag, key_version) VALUES (?, ?, ?, ?, ?, ?)',
  ).run('c1', 'p1', secret.ciphertext, secret.iv, secret.authTag, secret.keyVersion);
});

afterEach(() => db.close());

describe('repo store', () => {
  it('lists the principal first, then the others; tokens stay per repo', () => {
    const repos = createRepoStore(db, vault);
    expect(repos.list('p1')).toEqual([
      {
        id: MAIN_REPO_ID,
        principal: true,
        path: '',
        repoUrl: 'https://github.com/acme/api.git',
        role: 'other',
        previewBranch: 'preview',
        coolifyAppUuid: 'app-api',
        baseCommit: 'b0',
        status: 'ready',
        statusDetail: null,
      },
    ]);
    repos.insert({
      id: 'r1',
      projectId: 'p1',
      slug: 'web',
      role: 'frontend',
      repoUrl: 'https://github.com/acme/web.git',
      previewBranch: 'staging',
      coolifyAppUuid: null,
      token: WEB_TOKEN,
    });
    expect(repos.list('p1').map((r) => [r.id, r.path, r.status])).toEqual([
      [MAIN_REPO_ID, '', 'ready'],
      ['r1', 'web', 'creating'],
    ]);
    expect(repos.token('p1', MAIN_REPO_ID)).toBe(PRINCIPAL_TOKEN);
    expect(repos.token('p1', 'r1')).toBe(WEB_TOKEN);

    // The token is bound to its repo: copied to another row it does not decrypt.
    db.prepare(
      `INSERT INTO project_repos (id, project_id, slug, repo_url, token_ciphertext, token_iv,
         token_auth_tag, token_key_version)
       SELECT 'r2', project_id, 'copia', repo_url, token_ciphertext, token_iv, token_auth_tag,
         token_key_version FROM project_repos WHERE id = 'r1'`,
    ).run();
    expect(() => repos.token('p1', 'r2')).toThrow();
    expect(JSON.stringify(db.prepare('SELECT * FROM project_repos').all())).not.toContain(
      'WEBTOKEN',
    );

    repos.setBase('p1', 'r1', 'c1');
    repos.setStatus('p1', 'r1', 'ready', null);
    expect(repos.get('p1', 'r1')).toMatchObject({ baseCommit: 'c1', status: 'ready' });
    repos.markRemoved('p1', 'r1');
    expect(repos.get('p1', 'r1')).toBeUndefined();
    expect(() => repos.token('p1', 'r1')).toThrow();
    expect(repos.list('p1').map((r) => r.id)).toEqual([MAIN_REPO_ID, 'r2']);
    repos.forgetTokens('p1');
    expect(
      db
        .prepare('SELECT COUNT(*) AS n FROM project_repos WHERE token_ciphertext IS NOT NULL')
        .get(),
    ).toEqual({ n: 0 });
  });
});

describe('project DTO', () => {
  it('a project of one repo reads like before, plus its repo list without tokens', () => {
    const service = createProjectService({
      db,
      vault,
      paths: createProjectPaths('/nonexistent'),
      github: { verifyPushAccess: () => Promise.reject(new Error('not used')) },
      bootstrap: () => Promise.reject(new Error('not used')),
      author: { name: 'a', email: 'a@a' },
    });
    const project = projectDtoSchema.parse(service.get('p1'));
    expect(project).toMatchObject({
      repoUrl: 'https://github.com/acme/api.git',
      coolifyAppUuid: 'app-api',
      repos: [{ id: MAIN_REPO_ID, principal: true, path: '', coolifyAppUuid: 'app-api' }],
    });
    expect(service.list()).toEqual([project]);
    expect(JSON.stringify(project)).not.toContain('PRINCIPAL0');
  });
});
