import type { AppStatus } from '@devpod/shared';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Days left until the token's expiry day (UTC), counted from today's UTC date. */
export function tokenStatus(
  expiresAt: string | undefined,
  now: Date = new Date(),
): AppStatus['claudeToken'] {
  if (expiresAt === undefined) return { expiresAt: null, daysLeft: null };
  const expires = Date.parse(`${expiresAt}T00:00:00Z`);
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return { expiresAt, daysLeft: Math.round((expires - today) / DAY_MS) };
}
