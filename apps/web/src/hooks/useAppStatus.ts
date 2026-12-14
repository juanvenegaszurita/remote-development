import { useEffect, useState } from 'react';
import { type AppStatus, appStatusSchema } from '@devpod/shared';
import { api } from '../api.js';

const HOUR_MS = 60 * 60 * 1000;

/** GET /api/status once, then every hour (a PWA can stay open for days). */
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
    const timer = setInterval(() => void load(), HOUR_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);
  return status;
}
