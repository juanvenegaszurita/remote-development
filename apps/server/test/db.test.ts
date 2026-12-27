import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase, type Database } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import { migrations, type Migration } from '../src/db/migrations.js';

const TABLES = [
  'agents',
  'app_settings',
  'connectors',
  'github_tokens',
  'auth_sessions',
  'credentials',
  'deploy_pins',
  'login_codes',
  'messages',
  'orchestration_runs',
  'orchestrations',
  'project_databases',
  'project_members',
  'project_repos',
  'projects',
  'publishes',
  'push_subscriptions',
  'sessions',
  'tool_images',
  'users',
  'workflow_runs',
];

function tableNames(db: Database): string[] {
  return db
    .prepare<[], { name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((row) => row.name);
}

const open: Database[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const db of open.splice(0)) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function memory(): Database {
  const db = new BetterSqlite3(':memory:');
  db.pragma('foreign_keys = ON');
  open.push(db);
  return db;
}

describe('migrate', () => {
  it('creates every table of the schema', () => {
    const db = memory();
    const result = migrate(db);
    expect(result.applied).toEqual(migrations.map((m) => m.id));
    expect(tableNames(db)).toEqual([...TABLES, 'schema_migrations'].sort());
  });

  it('is idempotent: a second run applies nothing and keeps the data', () => {
    const db = memory();
    migrate(db);
    db.prepare(
      "INSERT INTO projects (id, slug, name, repo_url) VALUES ('p1', 'demo', 'Demo', 'https://github.com/x/y')",
    ).run();

    const second = migrate(db);
    expect(second.applied).toEqual([]);
    expect(second.current).toBe(migrations.at(-1)?.id);
    expect(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get()).toEqual({
      n: migrations.length,
    });
    expect(db.prepare('SELECT COUNT(*) AS n FROM projects').get()).toEqual({ n: 1 });
  });

  it('is idempotent across reopenings of the same file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'devpod-db-'));
    dirs.push(dir);
    const path = join(dir, 'devpod.sqlite');

    const first = openDatabase(path);
    first.close();
    const second = openDatabase(path);
    open.push(second);
    expect(tableNames(second)).toContain('projects');
    expect(migrate(second).applied).toEqual([]);
    expect(second.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(second.pragma('foreign_keys', { simple: true })).toBe(1);
  });

  it('applies only the new migrations later', () => {
    const db = memory();
    migrate(db);
    const extra: Migration = { id: 999, name: 'add_test', sql: 'CREATE TABLE extra (id INTEGER)' };
    expect(migrate(db, [...migrations, extra]).applied).toEqual([999]);
    expect(migrate(db, [...migrations, extra]).applied).toEqual([]);
  });

  it('rolls back a failing migration completely', () => {
    const db = memory();
    migrate(db);
    const broken: Migration = {
      id: 999,
      name: 'broken',
      sql: 'CREATE TABLE half (id INTEGER); THIS IS NOT SQL;',
    };
    expect(() => migrate(db, [...migrations, broken])).toThrow();
    expect(tableNames(db)).not.toContain('half');
    expect(migrate(db).current).toBe(migrations.at(-1)?.id);
  });

  it('workspace repos: an existing project keeps its repo as the principal', () => {
    const db = memory();
    migrate(db, migrations.slice(0, 6));
    db.prepare(
      "INSERT INTO projects (id, slug, name, repo_url, status) VALUES ('p1', 'demo', 'Demo', 'https://github.com/x/y', 'ready')",
    ).run();
    expect(migrate(db, migrations.slice(0, 7)).applied).toEqual([7]);
    expect(db.prepare("SELECT repo_role FROM projects WHERE id = 'p1'").get()).toEqual({
      repo_role: 'other',
    });
    const add = (id: string, slug: string, status = 'ready') =>
      db
        .prepare(
          "INSERT INTO project_repos (id, project_id, slug, repo_url, status) VALUES (?, 'p1', ?, 'https://github.com/x/w', ?)",
        )
        .run(id, slug, status);
    add('r1', 'web');
    expect(() => add('r2', 'web')).toThrow(/UNIQUE/);
    db.prepare("UPDATE project_repos SET status = 'removed' WHERE id = 'r1'").run();
    add('r2', 'web');
    expect(() => add('r3', 'api', 'otro')).toThrow(/CHECK/);
  });

  it('rejects unordered migration lists', () => {
    const db = memory();
    const bad: Migration[] = [
      { id: 2, name: 'b', sql: 'SELECT 1' },
      { id: 1, name: 'a', sql: 'SELECT 1' },
    ];
    expect(() => migrate(db, bad)).toThrow(/strictly increasing/);
  });
});

describe('schema constraints', () => {
  it('deletes credentials and sessions with their project', () => {
    const db = memory();
    migrate(db);
    db.prepare(
      "INSERT INTO projects (id, slug, name, repo_url) VALUES ('p1', 'demo', 'Demo', 'u')",
    ).run();
    db.prepare(
      "INSERT INTO credentials (id, project_id, ciphertext, iv, auth_tag) VALUES ('c1', 'p1', x'00', x'00', x'00')",
    ).run();
    db.prepare("INSERT INTO sessions (id, project_id) VALUES ('s1', 'p1')").run();
    db.prepare(
      "INSERT INTO messages (session_id, role, content) VALUES ('s1', 'user', 'hola')",
    ).run();

    db.prepare("DELETE FROM projects WHERE id = 'p1'").run();
    for (const table of ['credentials', 'sessions', 'messages']) {
      expect(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
    }
  });

  it('rejects unknown enum values and duplicate slugs', () => {
    const db = memory();
    migrate(db);
    db.prepare(
      "INSERT INTO projects (id, slug, name, repo_url) VALUES ('p1', 'demo', 'Demo', 'u')",
    ).run();
    expect(() =>
      db
        .prepare(
          "INSERT INTO projects (id, slug, name, repo_url) VALUES ('p2', 'demo', 'Otro', 'u')",
        )
        .run(),
    ).toThrow(/UNIQUE/);
    expect(() =>
      db
        .prepare(
          "INSERT INTO projects (id, slug, name, repo_url, workflow_mode) VALUES ('p3', 'x', 'X', 'u', 'yolo')",
        )
        .run(),
    ).toThrow(/CHECK/);
  });
});
