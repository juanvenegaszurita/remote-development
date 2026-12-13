import { SOCKET_CLOSE_GONE } from '@devpod/shared';
import { describe, expect, it } from 'vitest';
import { afterClose, CLOSE_UNAUTHORIZED, retryDelay } from './useSession.js';

describe('socket reconnection', () => {
  it('stops when the server closes for lost access', () => {
    expect(afterClose(CLOSE_UNAUTHORIZED, true)).toBe('unauthorized');
    expect(afterClose(CLOSE_UNAUTHORIZED, false)).toBe('unauthorized');
    // Archived project: never reconnect.
    expect(afterClose(SOCKET_CLOSE_GONE, true)).toBe('gone');
    expect(afterClose(SOCKET_CLOSE_GONE, false)).toBe('gone');
  });

  it('asks the API when the upgrade was refused (closed before open)', () => {
    expect(afterClose(1006, false)).toBe('check');
  });

  it('retries a socket that was open (network drop, server restart, too slow)', () => {
    for (const code of [1006, 1001, 1013]) expect(afterClose(code, true)).toBe('retry');
  });

  it('backs off up to 15 s', () => {
    expect([0, 1, 2, 3, 4, 10].map(retryDelay)).toEqual([1000, 2000, 4000, 8000, 15000, 15000]);
  });
});
