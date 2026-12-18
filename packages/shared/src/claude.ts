import { z } from 'zod';

/**
 * Where the Claude subscription token the server uses comes from (F19): the one an admin got
 * by signing in from the app (`login`), the CLAUDE_CODE_OAUTH_TOKEN variable of the pod
 * (`environment`), or none.
 */
export const claudeTokenSourceSchema = z.enum(['login', 'environment', 'none']);
export type ClaudeTokenSource = z.infer<typeof claudeTokenSourceSchema>;

/**
 * Sign-in with `claude setup-token` driven from the app: the server starts it, gives the
 * authorization link, takes the code the person pastes and keeps the token it prints. The
 * token itself never leaves the server.
 */
export const claudeLoginStateSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('idle') }),
  /** The CLI is starting: there is no link yet. */
  z.object({ status: z.literal('starting') }),
  /** Open `url`, sign in with Claude and paste the code it shows. */
  z.object({ status: z.literal('awaiting_code'), url: z.string() }),
  /** The code was sent; the CLI is exchanging it for the token. */
  z.object({ status: z.literal('verifying') }),
  z.object({ status: z.literal('done'), expiresAt: z.string() }),
  z.object({ status: z.literal('failed'), error: z.string() }),
]);
export type ClaudeLoginState = z.infer<typeof claudeLoginStateSchema>;

/** GET /api/claude/session. */
export const claudeSessionSchema = z.object({
  token: z.object({
    source: claudeTokenSourceSchema,
    /** YYYY-MM-DD; null when it is not known. */
    expiresAt: z.string().nullable(),
  }),
  login: claudeLoginStateSchema,
});
export type ClaudeSession = z.infer<typeof claudeSessionSchema>;

/** POST /api/claude/login/code. The code Claude shows: letters, digits and a few symbols. */
export const CLAUDE_LOGIN_CODE = /^[A-Za-z0-9_\-#.~%+/=:]{8,600}$/;
export const claudeLoginCodeInputSchema = z.object({
  code: z.string().trim().regex(CLAUDE_LOGIN_CODE, 'Pega el código tal como lo muestra Claude.'),
});
export type ClaudeLoginCodeInput = z.infer<typeof claudeLoginCodeInputSchema>;
