import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { DEFAULT_DATABASE_PATH } from './db/index.js';
import { parseMasterKey } from './credentials/vault.js';
import { DEFAULT_PROJECTS_ROOT } from './projects/paths.js';

// apps/server/{src,dist}/config.* -> apps/web/dist, in dev and in the image.
const DEFAULT_WEB_DIST = fileURLToPath(new URL('../../web/dist', import.meta.url));

const envSchema = z
  .object({
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    HOST: z.string().default('0.0.0.0'),
    DATABASE_PATH: z.string().min(1).default(DEFAULT_DATABASE_PATH),
    PROJECTS_ROOT: z.string().min(1).default(DEFAULT_PROJECTS_ROOT),
    MASTER_KEY: z.string({ error: 'MASTER_KEY is required' }),
    GIT_AUTHOR_NAME: z.string().min(1).default('DevPod'),
    GIT_AUTHOR_EMAIL: z.string().min(1).default('devpod@localhost'),
    APP_PASSWORD: z.string().min(12, 'APP_PASSWORD must have at least 12 characters').optional(),
    CF_ACCESS_AUD: z.string().min(1).optional(),
    CF_ACCESS_TEAM_DOMAIN: z.string().min(1).optional(),
    /** Google sign-in (F11-01): the OAuth client of Google Cloud, both or neither. */
    GOOGLE_CLIENT_ID: z.string().min(1).optional(),
    GOOGLE_CLIENT_SECRET: z.string().min(1).optional(),
    /** Address the PWA is opened at: Google returns to <PUBLIC_URL>/api/auth/google/callback. */
    PUBLIC_URL: z
      .url({ protocol: /^https?$/, error: 'PUBLIC_URL must be an http(s) URL' })
      .optional(),
    /** Comma-separated emails that are always admins (the first people in). */
    ADMIN_EMAILS: z
      .string()
      .transform((value) =>
        value
          .split(',')
          .map((email) => email.trim().toLowerCase())
          .filter(Boolean),
      )
      .pipe(z.array(z.email({ error: 'ADMIN_EMAILS must be emails separated by commas' })))
      .optional(),
    WEB_DIST: z.string().min(1).optional(),
    /** Proxies in front of the server (Coolify's Traefik = 1): the client IP is read past them. */
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
    /** Coolify's address and a read-only API token: both, or neither (no deploy status). */
    COOLIFY_API_URL: z
      .url({ protocol: /^https?$/, error: 'COOLIFY_API_URL must be an http(s) URL' })
      .optional(),
    COOLIFY_API_TOKEN: z.string().min(1).optional(),
    /** Contact the push services see in the VAPID token: mailto: or https:. */
    PUSH_SUBJECT: z
      .string()
      .regex(/^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/, 'PUSH_SUBJECT must be mailto: or https:')
      .default('mailto:devpod@example.com'),
    /** Day CLAUDE_CODE_OAUTH_TOKEN expires (claude setup-token gives one year): the PWA warns. */
    CLAUDE_TOKEN_EXPIRES_AT: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'CLAUDE_TOKEN_EXPIRES_AT must be YYYY-MM-DD')
      .refine(
        (value) => new Date(`${value}T00:00:00Z`).toISOString().startsWith(value),
        'CLAUDE_TOKEN_EXPIRES_AT is not a real date',
      )
      .optional(),
    /** Test tools for Claude (F7): apps in a sandbox and, with the next two, a browser. */
    DEVPOD_DEV_TOOLS: z.enum(['on', 'off']).default('off'),
    /** cli.js of @playwright/mcp; absent, no browser. */
    PLAYWRIGHT_MCP_CLI: z.string().startsWith('/').optional(),
    PLAYWRIGHT_BROWSERS_PATH: z.string().startsWith('/').optional(),
    /** mise's data folder (runtimes per project, F7-04); absent, no runtimes. */
    MISE_DATA_DIR: z.string().startsWith('/').optional(),
    /** mise binary, absolute: the shims point to it. */
    MISE_BIN: z.string().startsWith('/').default('/usr/local/bin/mise'),
  })
  .refine(
    (env) =>
      env.APP_PASSWORD !== undefined ||
      env.CF_ACCESS_AUD !== undefined ||
      env.GOOGLE_CLIENT_ID !== undefined,
    {
      message:
        'Set APP_PASSWORD, GOOGLE_CLIENT_ID or CF_ACCESS_AUD: the API never runs without an access layer',
    },
  )
  .refine(
    (env) => (env.GOOGLE_CLIENT_ID === undefined) === (env.GOOGLE_CLIENT_SECRET === undefined),
    {
      message: 'Set both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or neither',
    },
  )
  .refine((env) => env.GOOGLE_CLIENT_ID === undefined || env.PUBLIC_URL !== undefined, {
    message: 'GOOGLE_CLIENT_ID needs PUBLIC_URL (e.g. https://devpod.example.com)',
  })
  .refine(
    (env) =>
      env.GOOGLE_CLIENT_ID === undefined ||
      env.APP_PASSWORD !== undefined ||
      (env.ADMIN_EMAILS?.length ?? 0) > 0,
    { message: 'GOOGLE_CLIENT_ID needs ADMIN_EMAILS (or APP_PASSWORD): someone must get in first' },
  )
  .refine((env) => (env.COOLIFY_API_URL === undefined) === (env.COOLIFY_API_TOKEN === undefined), {
    message: 'Set both COOLIFY_API_URL and COOLIFY_API_TOKEN, or neither',
  })
  .refine((env) => env.CF_ACCESS_AUD === undefined || env.CF_ACCESS_TEAM_DOMAIN !== undefined, {
    message: 'CF_ACCESS_AUD needs CF_ACCESS_TEAM_DOMAIN (e.g. myteam.cloudflareaccess.com)',
  });

export interface Config {
  port: number;
  host: string;
  databasePath: string;
  projectsRoot: string;
  masterKey: Buffer;
  gitAuthor: { name: string; email: string };
  /** Built PWA; by default apps/web/dist next to this server. */
  webDist: string;
  trustProxyHops: number;
  /** VAPID subject of push notifications. */
  pushSubject: string;
  /** YYYY-MM-DD; absent, the PWA shows no expiry warning. */
  claudeTokenExpiresAt?: string;
  /** Absent: deploy status shows as not configured. */
  coolify?: { url: string; token: string };
  /** Absent: Claude gets no test tools. */
  devTools?: {
    browser?: { playwrightMcp: string; browsersPath: string };
    mise?: { dataDir: string; bin: string };
  };
  /** At least one is set; with both, a request must pass both. */
  access: {
    password?: string;
    cloudflare?: { audience: string; teamDomain: string };
    google?: { clientId: string; clientSecret: string; redirectUri: string };
  };
  /** Always admins (ADMIN_EMAILS), lowercase. */
  adminEmails: string[];
}

/** Validates the environment once at startup; the process exits if it is invalid. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // docker compose passes unset variables as "": treat them as missing so defaults apply.
  const present = Object.fromEntries(
    Object.entries(env).filter(([, value]) => value !== undefined && value.trim() !== ''),
  );
  const parsed = envSchema.parse(present);
  return {
    port: parsed.PORT,
    host: parsed.HOST,
    databasePath: parsed.DATABASE_PATH,
    projectsRoot: parsed.PROJECTS_ROOT,
    masterKey: parseMasterKey(parsed.MASTER_KEY),
    gitAuthor: { name: parsed.GIT_AUTHOR_NAME, email: parsed.GIT_AUTHOR_EMAIL },
    webDist: parsed.WEB_DIST ?? DEFAULT_WEB_DIST,
    trustProxyHops: parsed.TRUST_PROXY_HOPS,
    pushSubject: parsed.PUSH_SUBJECT,
    ...(parsed.CLAUDE_TOKEN_EXPIRES_AT === undefined
      ? {}
      : { claudeTokenExpiresAt: parsed.CLAUDE_TOKEN_EXPIRES_AT }),
    ...(parsed.COOLIFY_API_URL === undefined || parsed.COOLIFY_API_TOKEN === undefined
      ? {}
      : { coolify: { url: parsed.COOLIFY_API_URL, token: parsed.COOLIFY_API_TOKEN } }),
    ...(parsed.DEVPOD_DEV_TOOLS === 'off'
      ? {}
      : {
          devTools: {
            ...(parsed.PLAYWRIGHT_MCP_CLI && parsed.PLAYWRIGHT_BROWSERS_PATH
              ? {
                  browser: {
                    playwrightMcp: parsed.PLAYWRIGHT_MCP_CLI,
                    browsersPath: parsed.PLAYWRIGHT_BROWSERS_PATH,
                  },
                }
              : {}),
            ...(parsed.MISE_DATA_DIR
              ? { mise: { dataDir: parsed.MISE_DATA_DIR, bin: parsed.MISE_BIN } }
              : {}),
          },
        }),
    adminEmails: parsed.ADMIN_EMAILS ?? [],
    access: {
      ...(parsed.APP_PASSWORD === undefined ? {} : { password: parsed.APP_PASSWORD }),
      ...(parsed.GOOGLE_CLIENT_ID === undefined ||
      parsed.GOOGLE_CLIENT_SECRET === undefined ||
      parsed.PUBLIC_URL === undefined
        ? {}
        : {
            google: {
              clientId: parsed.GOOGLE_CLIENT_ID,
              clientSecret: parsed.GOOGLE_CLIENT_SECRET,
              redirectUri: new URL('/api/auth/google/callback', parsed.PUBLIC_URL).toString(),
            },
          }),
      ...(parsed.CF_ACCESS_AUD === undefined || parsed.CF_ACCESS_TEAM_DOMAIN === undefined
        ? {}
        : {
            cloudflare: {
              audience: parsed.CF_ACCESS_AUD,
              teamDomain: parsed.CF_ACCESS_TEAM_DOMAIN,
            },
          }),
    },
  };
}
