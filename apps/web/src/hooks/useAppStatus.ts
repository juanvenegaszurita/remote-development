import { useEffect, useState } from 'react';
import { type AppStatus, appStatusSchema } from '@devpod/shared';
import { api } from '../api.js';
import { onUsage } from '../projectEvents.js';

export const STATUS_POLL_MS = 60_000;

/**
 * GET /api/status now, every minute while the app is visible (turns of other projects or
 * people also use the subscription), on coming back to it and when a turn reports its use.
 */
export function useAppStatus(): AppStatus | null {
  const [status, setStatus] = useState<AppStatus | null>(null);
  useEffect(() => {
    let cancelled = false;
    const load = () =>
      api('/api/status', appStatusSchema).then(
        (next) => !cancelled && setStatus(next),
        () => undefined,
      );
    void load();
    const loadIfVisible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    const timer = setInterval(loadIfVisible, STATUS_POLL_MS);
    document.addEventListener('visibilitychange', loadIfVisible);
    const offUsage = onUsage(() => void load());
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', loadIfVisible);
      offUsage();
    };
  }, []);
  return status;
}
