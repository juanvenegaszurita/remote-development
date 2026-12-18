import type { AppStatus, ClaudeTokenSource, ClaudeUsage } from '@devpod/shared';
import type { FastifyInstance } from 'fastify';
import { tokenStatus } from '../status/token.js';

export interface StatusOptions {
  /** Day the token expires; a function when it can change (a sign-in from the app). */
  claudeTokenExpiresAt?: string | undefined | (() => string | undefined);
  /** Where the token comes from (F19). */
  claudeTokenSource?: () => ClaudeTokenSource;
  /** Last reported use of the subscription. */
  usage?: () => ClaudeUsage | null;
  now?: () => Date;
}

/** GET /api/status (behind the access layer, like every /api route but health). */
export function registerStatusRoutes(app: FastifyInstance, options: StatusOptions): void {
  app.get('/api/status', async (): Promise<AppStatus> => ({
    claudeToken: {
      ...tokenStatus(
        typeof options.claudeTokenExpiresAt === 'function'
          ? options.claudeTokenExpiresAt()
          : options.claudeTokenExpiresAt,
        options.now?.() ?? new Date(),
      ),
      ...(options.claudeTokenSource ? { source: options.claudeTokenSource() } : {}),
    },
    claudeUsage: options.usage?.() ?? null,
  }));
}
