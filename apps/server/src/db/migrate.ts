import type { Database } from 'better-sqlite3';
import { migrations as defaultMigrations, type Migration } from './migrations.js';

export interface MigrateResult {
  applied: number[];
  current: number;
}

/**
 * Applies pending migrations in order, each one in its own transaction.
 * Idempotent: already applied ids (recorded in schema_migrations) are skipped.
 */
export function migrate(
  db: Database,
  migrations: readonly Migration[] = defaultMigrations,
): MigrateResult {
  assertOrdered(migrations);

  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id         INTEGER PRIMARY KEY,
      name       TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    )
  `);

  const done = new Set(
    db
      .prepare<[], { id: number }>('SELECT id FROM schema_migrations')
      .all()
      .map((row) => row.id),
  );
  const record = db.prepare('INSERT INTO schema_migrations (id, name) VALUES (?, ?)');

  const applied: number[] = [];
  for (const migration of migrations) {
    if (done.has(migration.id)) continue;
    db.transaction(() => {
      db.exec(migration.sql);
      record.run(migration.id, migration.name);
    })();
    applied.push(migration.id);
  }

  const last = db
    .prepare<[], { id: number | null }>('SELECT MAX(id) AS id FROM schema_migrations')
    .get();
  return { applied, current: last?.id ?? 0 };
}

function assertOrdered(migrations: readonly Migration[]): void {
  let previous = 0;
  for (const { id, name } of migrations) {
    if (!Number.isInteger(id) || id <= previous) {
      throw new Error(`migration ids must be strictly increasing integers (at ${id} "${name}")`);
    }
    previous = id;
  }
}
