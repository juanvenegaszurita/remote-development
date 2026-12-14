import type { AppStatus } from '@devpod/shared';
import type { FastifyInstance } from 'fastify';
import { tokenStatus } from '../status/token.js';

export interface StatusOptions {
  claudeTokenExpiresAt?: string | undefined;
  now?: () => Date;
}

/** GET /api/status (behind the access layer, like every /api route but health). */
export function registerStatusRoutes(app: FastifyInstance, options: StatusOptions): void {
  app.get('/api/status', async (): Promise<AppStatus> => ({
    claudeToken: tokenStatus(options.claudeTokenExpiresAt, options.now?.() ?? new Date()),
  }));
}
