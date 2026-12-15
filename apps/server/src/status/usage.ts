import { claudeUsageSchema, type ClaudeUsage, type StreamEvent } from '@devpod/shared';
import type { Database } from '../db/index.js';

const KEY = 'claude_usage';

export interface UsageStore {
  /** The last use of the subscription the CLI reported; null before the first turn. */
  get(): ClaudeUsage | null;
  record(event: Extract<StreamEvent, { type: 'rate_limit' }>): void;
}

/**
 * Use of the subscription's windows (5 hours and 7 days). It comes from the `rate_limit_event`
 * of every turn, so it costs no extra call; it is kept in the database to survive a redeploy.
 */
export function createUsageStore(db: Database, now: () => Date = () => new Date()): UsageStore {
  const read = db.prepare<[string], { value: string }>(
    'SELECT value FROM app_settings WHERE key = ?',
  );
  const save = db.prepare<[string, string]>(
    `INSERT INTO app_settings (key, value) VALUES (?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  );

  const get = (): ClaudeUsage | null => {
    const row = read.get(KEY);
    if (!row) return null;
    try {
      return claudeUsageSchema.parse(JSON.parse(row.value));
    } catch {
      return null;
    }
  };

  return {
    get,
    record({ windows }) {
      if (!windows.fiveHour && !windows.sevenDay) return;
      const before = get();
      const usage: ClaudeUsage = {
        fiveHour: windows.fiveHour ?? before?.fiveHour ?? null,
        sevenDay: windows.sevenDay ?? before?.sevenDay ?? null,
        updatedAt: now().toISOString(),
      };
      save.run(KEY, JSON.stringify(usage));
    },
  };
}
