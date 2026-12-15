import type { AppStatus, ClaudeUsage } from '@devpod/shared';
import type { FastifyInstance } from 'fastify';
import { tokenStatus } from '../status/token.js';

export interface StatusOptions {
  claudeTokenExpiresAt?: string | undefined;
  /** Last reported use of the subscription. */
  usage?: () => ClaudeUsage | null;
  now?: () => Date;
}

/** GET /api/status (behind the access layer, like every /api route but health). */
export function registerStatusRoutes(app: FastifyInstance, options: StatusOptions): void {
  app.get('/api/status', async (): Promise<AppStatus> => ({
    claudeToken: tokenStatus(options.claudeTokenExpiresAt, options.now?.() ?? new Date()),
    claudeUsage: options.usage?.() ?? null,
  }));
}
