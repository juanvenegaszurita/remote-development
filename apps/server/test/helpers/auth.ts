import type { Auth } from '../../src/auth/index.js';

/** Lets every request in: only for tests of other routes. Real servers use createAuth. */
export const openAccess: Auth = {
  modes: [],
  password: null,
  authenticate: () => Promise.resolve(true),
  onRevoke: () => () => undefined,
  revoked: () => undefined,
};
