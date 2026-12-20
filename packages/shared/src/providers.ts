import { z } from 'zod';

/**
 * The AI providers a conversation can run on (F22). Claude is the original one and the default:
 * every feature of DevPod works with it. The others run the plain chat (see `PROVIDER_FEATURES`).
 */
export const PROVIDERS = ['claude', 'cursor'] as const;
export const providerSchema = z.enum(PROVIDERS);
export type Provider = z.infer<typeof providerSchema>;

export const DEFAULT_PROVIDER: Provider = 'claude';

export const PROVIDER_LABELS: Record<Provider, string> = {
  claude: 'Claude',
  cursor: 'Cursor',
};

/** What each provider can do in a conversation. */
export const PROVIDER_FEATURES: Record<
  Provider,
  { agents: boolean; connectors: boolean; browserTools: boolean; usage: boolean }
> = {
  claude: { agents: true, connectors: true, browserTools: true, usage: true },
  cursor: { agents: false, connectors: false, browserTools: false, usage: false },
};

/** One provider as the pod sees it, for GET /api/status. */
export const providerStatusSchema = z.object({
  id: providerSchema,
  label: z.string(),
  /** The CLI is in the pod. Always true for Claude. */
  installed: z.boolean(),
  /** It has credentials: a conversation on it can run. */
  configured: z.boolean(),
});
export type ProviderStatus = z.infer<typeof providerStatusSchema>;

/** Where the Cursor API key comes from (the same idea as the Claude token). */
export const cursorKeySourceSchema = z.enum(['saved', 'environment', 'none']);
export type CursorKeySource = z.infer<typeof cursorKeySourceSchema>;

/**
 * Sign-in to Cursor with the account, without an API key (F23): the server runs
 * `cursor-agent login` in a terminal, gives the link, and the person approves it in their
 * browser; the CLI notices on its own, so there is no code to paste.
 */
export const cursorLoginStateSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('idle') }),
  /** The CLI is starting: there is no link yet. */
  z.object({ status: z.literal('starting') }),
  /** Open `url`, sign in to Cursor and approve; the CLI finishes by itself. */
  z.object({ status: z.literal('awaiting_approval'), url: z.string() }),
  z.object({ status: z.literal('done') }),
  z.object({ status: z.literal('failed'), error: z.string() }),
]);
export type CursorLoginState = z.infer<typeof cursorLoginStateSchema>;

/** GET /api/cursor/session (admins). Never carries the key or the sign-in's files. */
export const cursorSessionSchema = z.object({
  installed: z.boolean(),
  key: z.object({ source: cursorKeySourceSchema }),
  /** An admin signed in with the account (F23): no API key needed. */
  signedIn: z.boolean().default(false),
  login: cursorLoginStateSchema.default({ status: 'idle' }),
});
export type CursorSession = z.infer<typeof cursorSessionSchema>;

/** PUT /api/cursor/key. */
export const cursorKeyInputSchema = z.object({
  key: z.string().trim().min(10, 'Pega la API key de Cursor').max(512),
});
export type CursorKeyInput = z.infer<typeof cursorKeyInputSchema>;

/** What `cursor-agent status` said when the saved key was tried; informative only. */
export const cursorCheckSchema = z.object({
  session: cursorSessionSchema,
  check: z.enum(['ok', 'failed', 'unavailable']),
});
export type CursorCheck = z.infer<typeof cursorCheckSchema>;
