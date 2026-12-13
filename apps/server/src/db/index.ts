import BetterSqlite3, { type Database } from 'better-sqlite3';
import { migrate } from './migrate.js';

export type { Database } from 'better-sqlite3';

/** Outside /workspace/projects on purpose: the CLI sandbox denies reading /workspace/data. */
export const DEFAULT_DATABASE_PATH = '/workspace/data/devpod.sqlite';

export function openDatabase(path: string = DEFAULT_DATABASE_PATH): Database {
  const db = new BetterSqlite3(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  return db;
}
