import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];

/** A login started here must come back within this time. */
export const PENDING_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING = 1000;

export interface GoogleIdentity {
  sub: string;
  email: string;
  name: string;
}

export type GoogleLoginErrorCode = 'denied' | 'expired' | 'failed';

export class GoogleLoginError extends Error {
  override name = 'GoogleLoginError';
  constructor(
    readonly code: GoogleLoginErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface GoogleLoginOptions {
  clientId: string;
  clientSecret: string;
  /** <PUBLIC_URL>/api/auth/google/callback, registered in the Google Cloud client. */
  redirectUri: string;
  /** Google's signing keys; tests pass a local set. */
  keys?: JWTVerifyGetKey;
  /** The code exchange; tests answer it themselves. */
  fetch?: typeof fetch;
  now?: () => number;
}

export interface GoogleLogin {
  /** Where to send the browser, and the value of the cookie that ties the return to it. */
  start(): { url: string; binding: string };
  /** Checks the return from Google (query of the callback) and gives who logged in. */
  finish(query: Record<string, unknown>, binding: string | undefined): Promise<GoogleIdentity>;
}

interface Pending {
  binding: string;
  nonce: string;
  verifier: string;
  expiresAt: number;
}

const random = () => randomBytes(32).toString('base64url');

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Google sign-in as OpenID Connect, authorization code with PKCE. The state names a login kept
 * in memory (nonce and code verifier); a cookie on the browser that started it must come back
 * with it, so another site cannot finish a login in someone else's browser. The ID token is
 * checked with Google's keys: issuer, audience, nonce and a verified email.
 */
export function createGoogleLogin(options: GoogleLoginOptions): GoogleLogin {
  const now = options.now ?? Date.now;
  const doFetch = options.fetch ?? fetch;
  const keys = options.keys ?? createRemoteJWKSet(new URL(CERTS_URL));
  const pending = new Map<string, Pending>();

  function prune() {
    const at = now();
    for (const [state, login] of pending) if (login.expiresAt <= at) pending.delete(state);
    while (pending.size >= MAX_PENDING) {
      const oldest = pending.keys().next().value;
      if (oldest === undefined) break;
      pending.delete(oldest);
    }
  }

  async function exchange(code: string, verifier: string): Promise<string> {
    let response: Response;
    try {
      response = await doFetch(TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          client_id: options.clientId,
          client_secret: options.clientSecret,
          redirect_uri: options.redirectUri,
          code_verifier: verifier,
        }).toString(),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new GoogleLoginError('failed', 'token endpoint unreachable');
    }
    const body: unknown = await response.json().catch(() => null);
    const idToken =
      typeof body === 'object' && body !== null && 'id_token' in body ? body.id_token : undefined;
    if (!response.ok || typeof idToken !== 'string') {
      throw new GoogleLoginError('failed', `token endpoint answered ${response.status}`);
    }
    return idToken;
  }

  return {
    start() {
      prune();
      const state = random();
      const login: Pending = {
        binding: random(),
        nonce: random(),
        verifier: random(),
        expiresAt: now() + PENDING_TTL_MS,
      };
      pending.set(state, login);
      const challenge = createHash('sha256').update(login.verifier).digest('base64url');
      const url = new URL(AUTHORIZE_URL);
      url.search = new URLSearchParams({
        client_id: options.clientId,
        redirect_uri: options.redirectUri,
        response_type: 'code',
        scope: 'openid email profile',
        state,
        nonce: login.nonce,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        prompt: 'select_account',
      }).toString();
      return { url: url.toString(), binding: login.binding };
    },

    async finish(query, binding) {
      const state = typeof query.state === 'string' ? query.state : '';
      const login = pending.get(state);
      // One use only, whatever happens next.
      pending.delete(state);
      if (!login || login.expiresAt <= now() || binding === undefined) {
        throw new GoogleLoginError('expired', 'unknown or expired login');
      }
      if (!sameText(login.binding, binding)) {
        throw new GoogleLoginError('expired', 'login started in another browser');
      }
      if (typeof query.error === 'string') {
        throw new GoogleLoginError(
          query.error === 'access_denied' ? 'denied' : 'failed',
          `google answered ${query.error.slice(0, 64)}`,
        );
      }
      if (typeof query.code !== 'string' || query.code === '' || query.code.length > 2048) {
        throw new GoogleLoginError('failed', 'no code');
      }
      const idToken = await exchange(query.code, login.verifier);
      let claims: Record<string, unknown>;
      try {
        ({ payload: claims } = await jwtVerify(idToken, keys, {
          issuer: ISSUERS,
          audience: options.clientId,
          algorithms: ['RS256'],
        }));
      } catch {
        throw new GoogleLoginError('failed', 'invalid id token');
      }
      const { sub, email, email_verified: verified, nonce, name } = claims;
      if (typeof nonce !== 'string' || !sameText(nonce, login.nonce)) {
        throw new GoogleLoginError('failed', 'nonce mismatch');
      }
      if (typeof sub !== 'string' || typeof email !== 'string' || verified !== true) {
        throw new GoogleLoginError('failed', 'no verified email');
      }
      return {
        sub,
        email: email.toLowerCase(),
        name: typeof name === 'string' ? name.slice(0, 200) : '',
      };
    },
  };
}
