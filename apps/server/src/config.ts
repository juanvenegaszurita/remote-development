import { z } from 'zod';
import { DEFAULT_DATABASE_PATH } from './db/index.js';
import { parseMasterKey } from './credentials/vault.js';
import { DEFAULT_PROJECTS_ROOT } from './projects/paths.js';

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().default('0.0.0.0'),
  DATABASE_PATH: z.string().min(1).default(DEFAULT_DATABASE_PATH),
  PROJECTS_ROOT: z.string().min(1).default(DEFAULT_PROJECTS_ROOT),
  MASTER_KEY: z.string({ error: 'MASTER_KEY is required' }),
  GIT_AUTHOR_NAME: z.string().min(1).default('DevPod'),
  GIT_AUTHOR_EMAIL: z.string().min(1).default('devpod@localhost'),
});

export interface Config {
  port: number;
  host: string;
  databasePath: string;
  projectsRoot: string;
  masterKey: Buffer;
  gitAuthor: { name: string; email: string };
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
  };
}
