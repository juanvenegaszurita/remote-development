import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

export const CF_ACCESS_HEADER = 'cf-access-jwt-assertion';

export interface CloudflareAccessOptions {
  /** Team domain, e.g. "miequipo.cloudflareaccess.com" (with or without https://). */
  teamDomain: string;
  /** Application Audience (AUD) tag of the Access application. */
  audience: string;
  /** Key source; defaults to the team's public certs. Tests pass a local set. */
  keys?: JWTVerifyGetKey;
}

export interface CloudflareAccess {
  /** True if the token is a valid Access JWT for this application. */
  verify(token: string): Promise<boolean>;
}

export function normalizeTeamDomain(value: string): string {
  return value
    .trim()
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '');
}

/** Checks the JWT that Cloudflare Access puts in Cf-Access-Jwt-Assertion. */
export function createCloudflareAccess(options: CloudflareAccessOptions): CloudflareAccess {
  const issuer = `https://${normalizeTeamDomain(options.teamDomain)}`;
  const keys = options.keys ?? createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`));
  return {
    async verify(token) {
      if (token === '') return false;
      try {
        await jwtVerify(token, keys, {
          issuer,
          audience: options.audience,
          algorithms: ['RS256'],
        });
        return true;
      } catch {
        return false;
      }
    },
  };
}
