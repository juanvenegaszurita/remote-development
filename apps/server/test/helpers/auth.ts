import { OWNER_USER_ID, type CurrentUser } from '@devpod/shared';
import type { Auth } from '../../src/auth/index.js';
import type { UserStore } from '../../src/auth/users.js';

export const testAdmin: CurrentUser = {
  id: OWNER_USER_ID,
  email: null,
  name: 'Acceso con contraseña',
  role: 'admin',
};

const noUsers: UserStore = {
  get: (id) => (id === testAdmin.id ? testAdmin : undefined),
  byEmail: () => undefined,
  list: () => [],
  add: () => {
    throw new Error('not used');
  },
  setRole: () => {
    throw new Error('not used');
  },
  remove: () => {
    throw new Error('not used');
  },
  recordLogin: () => undefined,
};

/** Lets every request in as an admin: only for tests of other routes. Real servers use createAuth. */
export const openAccess: Auth = {
  modes: [],
  password: null,
  email: null,
  users: noUsers,
  gate: () => Promise.resolve(true),
  authenticate: () => Promise.resolve(testAdmin),
  logout: () => undefined,
  onRevoke: () => () => undefined,
  revoked: () => undefined,
};
