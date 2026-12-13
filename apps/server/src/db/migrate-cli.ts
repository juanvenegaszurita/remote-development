// Run by deploy/entrypoint.sh before the server starts.
import BetterSqlite3 from 'better-sqlite3';
import { DEFAULT_DATABASE_PATH } from './index.js';
import { migrate } from './migrate.js';

const path = process.env['DATABASE_PATH'] ?? DEFAULT_DATABASE_PATH;
const db = new BetterSqlite3(path);
try {
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  const { applied, current } = migrate(db);
  console.log(
    applied.length > 0
      ? `migrations: applied ${applied.join(', ')}; schema at ${current}`
      : `migrations: up to date (schema at ${current})`,
  );
} finally {
  db.close();
}
