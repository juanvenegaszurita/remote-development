import { readFile, realpath, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { z } from 'zod';

/** File of the project that says how to start its apps (F7). */
export const APP_CONFIG_FILE = 'devpod.json';
/** The first app listens on this port, the next on the one after... */
export const FIRST_APP_PORT = 4500;
export const MAX_APPS = 10;

const RESERVED_ENV = new Set(['PATH', 'HOME', 'PORT', 'TMPDIR', 'USER', 'SHELL']);

const appSchema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9-]{0,30}$/, 'name: lowercase letters, digits and dashes'),
  /** Folder of the app, relative to the project (a repo folder in a workspace). */
  cwd: z.string().max(200).default('.'),
  /** Runs with `sh -c`; the app must listen on 127.0.0.1:$PORT. */
  command: z.string().min(1).max(2000),
  /** Path asked until the app answers: then it is ready. */
  ready: z.string().startsWith('/').max(500).default('/'),
  readyTimeoutSeconds: z.number().int().min(5).max(600).default(120),
  env: z
    .record(z.string().regex(/^[A-Z_][A-Z0-9_]{0,63}$/), z.string().max(2000))
    .default({})
    .refine(
      (env) => Object.keys(env).every((k) => !RESERVED_ENV.has(k) && !k.startsWith('DEVPOD_')),
      {
        message: 'env cannot set PATH, HOME, PORT, TMPDIR, USER, SHELL or DEVPOD_*',
      },
    ),
});

const configSchema = z.object({
  apps: z
    .array(appSchema)
    .min(1)
    .max(MAX_APPS)
    .refine((apps) => new Set(apps.map((a) => a.name)).size === apps.length, {
      message: 'app names must be unique',
    }),
});

export interface AppSpec {
  name: string;
  /** Absolute folder, checked to be inside the project. */
  dir: string;
  command: string;
  ready: string;
  readyTimeoutMs: number;
  port: number;
  env: Record<string, string>;
}

export class AppConfigError extends Error {
  override name = 'AppConfigError';
}

/** Environment name of an app's URL: web-api -> DEVPOD_APP_WEB_API_URL. */
export const appUrlVar = (name: string): string =>
  `DEVPOD_APP_${name.toUpperCase().replace(/-/g, '_')}_URL`;

export const appUrl = (port: number): string => `http://127.0.0.1:${port}`;

/** Reads devpod.json: every app with its port and its folder resolved inside the project. */
export async function loadAppConfig(projectDir: string): Promise<AppSpec[]> {
  let text: string;
  try {
    text = await readFile(join(projectDir, APP_CONFIG_FILE), 'utf8');
  } catch {
    throw new AppConfigError(
      `${APP_CONFIG_FILE} not found in the project root. Create it, for example: {"apps": [{"name": "web", "command": "npm run dev -- --host 127.0.0.1 --port $PORT"}]}`,
    );
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new AppConfigError(`${APP_CONFIG_FILE} is not valid JSON: ${(error as Error).message}`);
  }
  const parsed = configSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new AppConfigError(
      `${APP_CONFIG_FILE} is invalid at ${issue?.path.join('.') || '(root)'}: ${issue?.message ?? 'invalid'}`,
    );
  }
  const root = await realpath(projectDir);
  const specs: AppSpec[] = [];
  for (const [index, app] of parsed.data.apps.entries()) {
    let dir: string;
    try {
      dir = await realpath(join(root, app.cwd));
    } catch {
      throw new AppConfigError(`app ${app.name}: folder ${app.cwd} does not exist`);
    }
    if (dir !== root && !dir.startsWith(root + sep)) {
      throw new AppConfigError(`app ${app.name}: folder ${app.cwd} is outside the project`);
    }
    if (!(await stat(dir)).isDirectory()) {
      throw new AppConfigError(`app ${app.name}: ${app.cwd} is not a folder`);
    }
    specs.push({
      name: app.name,
      dir,
      command: app.command,
      ready: app.ready,
      readyTimeoutMs: app.readyTimeoutSeconds * 1000,
      port: FIRST_APP_PORT + index,
      env: app.env,
    });
  }
  return specs;
}
