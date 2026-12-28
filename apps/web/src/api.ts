import { apiErrorSchema } from '@devpod/shared';
import type { z } from 'zod';
import { notifyUnauthorized } from './authEvents.js';
import { notifyOutdated } from './updateEvents.js';
import { DEV_VERSION, WEB_VERSION } from './version.js';

export class ApiError extends Error {
  override name = 'ApiError';
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body: unknown,
    /** Form field the server blamed, if any. */
    readonly field?: string,
  ) {
    super(message);
  }
}

/** JSON call to the API with the session cookie; the response is validated with `schema`. */
export async function api<S extends z.ZodType>(
  path: string,
  schema: S,
  init: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<z.infer<S>> {
  const response = await fetch(path, {
    method: init.method ?? 'GET',
    credentials: 'same-origin',
    headers: {
      // The server refuses a PWA older than the one it serves (F37).
      ...(WEB_VERSION === DEV_VERSION ? {} : { 'x-devpod-web': WEB_VERSION }),
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    ...(init.signal ? { signal: init.signal } : {}),
  });
  const text = await response.text();
  let body: unknown;
  try {
    body = text === '' ? undefined : JSON.parse(text);
  } catch {
    body = text;
  }
  if (!response.ok) {
    // The login and the auth check handle their own 401.
    if (response.status === 401 && !path.startsWith('/api/auth/')) notifyUnauthorized();
    const parsed = apiErrorSchema.safeParse(body);
    if (response.status === 426 && parsed.success && parsed.data.error === 'client_outdated') {
      notifyOutdated();
    }
    throw new ApiError(
      response.status,
      parsed.success ? parsed.data.error : 'http_error',
      parsed.success ? parsed.data.message : `Error ${response.status} del servidor`,
      body,
      parsed.success ? parsed.data.field : undefined,
    );
  }
  return schema.parse(body);
}
