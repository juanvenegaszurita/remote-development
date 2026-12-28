// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { api, ApiError } from './api.js';
import { App } from './App.js';
import { recallMessage, rememberMessage, resetMessages } from './chat/messageDraft.js';
import { Composer } from './chat/Composer.js';
import { getDraft, resetDrafts, setDraft } from './files/drafts.js';
import { isOutdated, useUpdateRequired } from './hooks/useUpdateRequired.js';
import {
  applyUpdate,
  markUpdateAttempt,
  mayReloadByItself,
  restoreAfterUpdate,
  saveBeforeUpdate,
} from './update.js';
import { notifyOutdated, onOutdated } from './updateEvents.js';

// This build of the PWA says it is version 2.0.0.
vi.mock('./version.js', () => ({ DEV_VERSION: 'dev', WEB_VERSION: '2.0.0' }));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetDrafts();
  resetMessages();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const json = (value: unknown, status = 200) => Promise.resolve(Response.json(value, { status }));

describe('the version in every request (F37)', () => {
  it('says which PWA this is, with or without a body', async () => {
    const fetchMock = vi.fn(() => json({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    await api('/api/x', z.object({ ok: z.boolean() }));
    await api('/api/x', z.object({ ok: z.boolean() }), { method: 'POST', body: { a: 1 } });
    const headers = fetchMock.mock.calls.map(
      (call) => (call as unknown as [string, RequestInit])[1].headers,
    );
    expect(headers[0]).toEqual({ 'x-devpod-web': '2.0.0' });
    expect(headers[1]).toEqual({ 'x-devpod-web': '2.0.0', 'content-type': 'application/json' });
  });

  it('a 426 from the server makes the app update, and is still an error for the caller', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        json({ error: 'client_outdated', message: 'Hay una versión nueva.', web: '2.1.0' }, 426),
      ),
    );
    const heard = vi.fn();
    const off = onOutdated(heard);
    await expect(api('/api/x', z.object({}))).rejects.toBeInstanceOf(ApiError);
    expect(heard).toHaveBeenCalledOnce();
    off();
  });

  it('another error does not', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => json({ error: 'nope', message: 'No.' }, 409)),
    );
    const heard = vi.fn();
    const off = onOutdated(heard);
    await expect(api('/api/x', z.object({}))).rejects.toBeInstanceOf(ApiError);
    expect(heard).not.toHaveBeenCalled();
    off();
  });
});

describe('finding out that there is a newer version (F37)', () => {
  it('it is different, not newer; and "dev" has nothing to compare', () => {
    expect(isOutdated('2.0.0', '2.1.0')).toBe(true);
    // A rollback of the deploy brings the browsers back too.
    expect(isOutdated('2.1.0', '2.0.0')).toBe(true);
    expect(isOutdated('2.0.0', '2.0.0')).toBe(false);
    expect(isOutdated('2.0.0', null)).toBe(false);
    expect(isOutdated('2.0.0', 'dev')).toBe(false);
    expect(isOutdated('dev', '2.0.0')).toBe(false);
  });

  const serving = (web: string) => vi.fn(() => json({ web, server: '1.0.0' }));

  it('asks when it opens, and does nothing while the version is the same', async () => {
    const fetchMock = serving('2.0.0');
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderHook(() => useUpdateRequired('2.0.0', 60_000));
    await act(async () => undefined);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/version',
      expect.objectContaining({ cache: 'no-store' }),
    );
    expect(result.current).toBe(false);
  });

  it('is required as soon as another version is being served, and it stays so', async () => {
    const fetchMock = serving('2.1.0');
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderHook(() => useUpdateRequired('2.0.0', 60_000));
    await act(async () => undefined);
    expect(result.current).toBe(true);
    // It does not go on asking.
    const calls = fetchMock.mock.calls.length;
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('online'));
    });
    expect(fetchMock.mock.calls.length).toBe(calls);
    expect(result.current).toBe(true);
  });

  it('asks again every minute while visible, when it comes back, and when the network returns', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let web = '2.0.0';
    const fetchMock = vi.fn(() => json({ web }));
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderHook(() => useUpdateRequired('2.0.0', 60_000));
    await act(async () => undefined);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(result.current).toBe(false);
    // The next deploy lands.
    web = '2.2.0';
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(result.current).toBe(true);
  });

  it('a request that fails, or a server without the route, is not a new version', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('sin red'))),
    );
    const offline = renderHook(() => useUpdateRequired('2.0.0', 60_000));
    await act(async () => undefined);
    expect(offline.result.current).toBe(false);
    vi.stubGlobal(
      'fetch',
      vi.fn(() => json({ error: 'not_found' }, 404)),
    );
    const old = renderHook(() => useUpdateRequired('2.0.0', 60_000));
    await act(async () => undefined);
    expect(old.result.current).toBe(false);
  });

  it('a 426 on any request says it at once, without waiting for the minute', async () => {
    vi.stubGlobal('fetch', serving('2.0.0'));
    const { result } = renderHook(() => useUpdateRequired('2.0.0', 60_000));
    await act(async () => undefined);
    act(() => notifyOutdated());
    expect(result.current).toBe(true);
  });

  it('a development build asks nothing', async () => {
    const fetchMock = serving('9.9.9');
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderHook(() => useUpdateRequired('dev', 60_000));
    await act(async () => undefined);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current).toBe(false);
  });
});

describe('updating without losing what was being done (F37)', () => {
  it('keeps the file drafts and the unsent messages, and brings them back once', () => {
    setDraft('p1', 'src/a.ts', { text: 'sin guardar', base: 'v1' });
    rememberMessage('p1:s1', 'mensaje a medias');
    saveBeforeUpdate();
    resetDrafts();
    resetMessages();
    expect(getDraft('p1', 'src/a.ts')).toBeUndefined();

    restoreAfterUpdate();
    expect(getDraft('p1', 'src/a.ts')).toEqual({ text: 'sin guardar', base: 'v1' });
    expect(recallMessage('p1:s1')).toBe('mensaje a medias');
    // Once: nothing stays in the storage.
    expect(localStorage.getItem('devpod-update-draft')).toBeNull();
    resetDrafts();
    restoreAfterUpdate();
    expect(getDraft('p1', 'src/a.ts')).toBeUndefined();
  });

  it('writes nothing when there is nothing to keep', () => {
    saveBeforeUpdate();
    expect(localStorage.getItem('devpod-update-draft')).toBeNull();
  });

  it('does not bring back something old, or something that is not what it kept', () => {
    setDraft('p1', 'a', { text: 'x', base: 'v' });
    saveBeforeUpdate(1_000);
    resetDrafts();
    restoreAfterUpdate(1_000 + 11 * 60_000);
    expect(getDraft('p1', 'a')).toBeUndefined();
    expect(localStorage.getItem('devpod-update-draft')).toBeNull();

    for (const raw of ['{ no es json', '{"at": "ayer"}', '[]', 'null']) {
      localStorage.setItem('devpod-update-draft', raw);
      expect(() => restoreAfterUpdate()).not.toThrow();
      expect(localStorage.getItem('devpod-update-draft')).toBeNull();
    }
  });

  it('does not overwrite what was written after the reload', () => {
    setDraft('p1', 'a', { text: 'viejo', base: 'v' });
    saveBeforeUpdate();
    resetDrafts();
    setDraft('p1', 'a', { text: 'nuevo', base: 'v2' });
    restoreAfterUpdate();
    expect(getDraft('p1', 'a')?.text).toBe('nuevo');
  });

  it('a storage that is full does not stop the update', () => {
    setDraft('p1', 'a', { text: 'x', base: 'v' });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(() => saveBeforeUpdate()).not.toThrow();
    vi.restoreAllMocks();
  });

  it('applyUpdate saves the work, removes the service workers and their caches, and reloads', async () => {
    setDraft('p1', 'a', { text: 'x', base: 'v' });
    const unregister = vi.fn(() => Promise.resolve(true));
    vi.stubGlobal('navigator', {
      ...navigator,
      serviceWorker: { getRegistrations: () => Promise.resolve([{ unregister }, { unregister }]) },
    });
    const deleted: string[] = [];
    vi.stubGlobal('caches', {
      keys: () => Promise.resolve(['devpod-shell-2.0.0', 'devpod-assets-2.0.0', 'otra-app']),
      delete: (key: string) => {
        deleted.push(key);
        return Promise.resolve(true);
      },
    });
    const reload = vi.fn();
    await applyUpdate({ reload });
    expect(localStorage.getItem('devpod-update-draft')).not.toBeNull();
    expect(unregister).toHaveBeenCalledTimes(2);
    // Only its own caches.
    expect(deleted).toEqual(['devpod-shell-2.0.0', 'devpod-assets-2.0.0']);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('reloads even where there is no service worker or no caches', async () => {
    vi.stubGlobal('navigator', { ...navigator, serviceWorker: undefined });
    vi.stubGlobal('caches', undefined);
    const reload = vi.fn();
    await applyUpdate({ reload });
    expect(reload).toHaveBeenCalledOnce();
  });

  it('reloads even if removing the caches fails', async () => {
    vi.stubGlobal('navigator', {
      ...navigator,
      serviceWorker: { getRegistrations: () => Promise.reject(new Error('no')) },
    });
    vi.stubGlobal('caches', { keys: () => Promise.reject(new Error('no')) });
    const reload = vi.fn();
    await applyUpdate({ reload });
    expect(reload).toHaveBeenCalledOnce();
  });

  it('does not reload by itself twice in a row when the first one did not help', () => {
    expect(mayReloadByItself(1_000)).toBe(true);
    markUpdateAttempt(1_000);
    expect(mayReloadByItself(1_000 + 10_000)).toBe(false);
    expect(mayReloadByItself(1_000 + 31_000)).toBe(true);
  });
});

describe('the message that was being written (F37)', () => {
  const Chat = ({ draftKey }: { draftKey: string }) => {
    const [sent, setSent] = useState<string[]>([]);
    return (
      <>
        <Composer
          draftKey={draftKey}
          disabled={false}
          running={false}
          onSend={(text) => setSent((all) => [...all, text])}
          onStop={() => undefined}
        />
        <output aria-label="enviados">{sent.join('|')}</output>
      </>
    );
  };
  const box = () => screen.getByLabelText('Mensaje para Claude') as HTMLTextAreaElement;

  it('is still there when the chat is left and opened again, and not in another chat', () => {
    const first = render(<Chat draftKey="p1:s1" />);
    fireEvent.change(box(), { target: { value: 'a medias' } });
    first.unmount();
    render(<Chat draftKey="p1:s1" />);
    expect(box().value).toBe('a medias');
    cleanup();
    render(<Chat draftKey="p1:otro" />);
    expect(box().value).toBe('');
  });

  it('is forgotten when it is sent', () => {
    const first = render(<Chat draftKey="p1:s1" />);
    fireEvent.change(box(), { target: { value: 'listo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    expect(screen.getByLabelText('enviados').textContent).toBe('listo');
    first.unmount();
    render(<Chat draftKey="p1:s1" />);
    expect(box().value).toBe('');
  });

  it('comes back after the page updates', () => {
    const first = render(<Chat draftKey="p1:s1" />);
    fireEvent.change(box(), { target: { value: 'antes de actualizar' } });
    saveBeforeUpdate();
    first.unmount();
    resetMessages();
    restoreAfterUpdate();
    render(<Chat draftKey="p1:s1" />);
    expect(box().value).toBe('antes de actualizar');
  });
});

describe('the whole app under a newer version (F37)', () => {
  const serve = (web: string) =>
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        url.startsWith('/api/version')
          ? json({ web, server: '1.0.0' })
          : json({ error: 'boom', message: 'Falla.' }, 500),
      ),
    );

  it('is covered and cannot be reached when the server serves another web', async () => {
    serve('2.1.0');
    const { container } = render(<App />);
    expect(await screen.findByRole('alertdialog')).toBeTruthy();
    // Everything under the notice is inert: not with the mouse, not with the keyboard.
    expect(container.querySelector('.contents')?.hasAttribute('inert')).toBe(true);
  });

  it('is left alone while it is the same web', async () => {
    serve('2.0.0');
    const { container } = render(<App />);
    await act(async () => undefined);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(container.querySelector('.contents')?.hasAttribute('inert')).toBe(false);
  });
});
