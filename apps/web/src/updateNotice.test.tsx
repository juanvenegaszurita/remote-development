// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UPDATE_COUNTDOWN, UpdateRequired } from './components/UpdateRequired.js';
import { markUpdateAttempt } from './update.js';

// The real update reloads the page: here it is only counted.
const apply = vi.hoisted(() => vi.fn());
vi.mock('./update.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  applyUpdate: apply,
}));

beforeEach(() => {
  sessionStorage.clear();
  apply.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('the notice that covers the app (F37)', () => {
  it('cannot be closed, and says the old version cannot be used any more', () => {
    render(<UpdateRequired />);
    const dialog = screen.getByRole('alertdialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(screen.getByText('Hay una versión nueva')).toBeTruthy();
    expect(screen.getByText(/ya no se puede seguir usando/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /cerrar|cancelar/i })).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByRole('alertdialog')).toBeTruthy();
  });

  it('the button updates now', () => {
    render(<UpdateRequired />);
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar ahora' }));
    expect(apply).toHaveBeenCalledOnce();
    expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(true);
    expect(sessionStorage.getItem('devpod-update-attempt')).not.toBeNull();
  });

  it('updates by itself after the count, once', async () => {
    vi.useFakeTimers();
    render(<UpdateRequired />);
    expect(screen.getByRole('status').textContent).toBe(
      `Se actualiza solo en ${UPDATE_COUNTDOWN} s.`,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(screen.getByRole('status').textContent).toBe(
      `Se actualiza solo en ${UPDATE_COUNTDOWN - 2} s.`,
    );
    expect(apply).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UPDATE_COUNTDOWN * 1000);
    });
    expect(apply).toHaveBeenCalledOnce();
  });

  it('after an update that did not help, it does not reload again by itself', async () => {
    vi.useFakeTimers();
    markUpdateAttempt(Date.now());
    render(<UpdateRequired />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(apply).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toMatch(/No se pudo actualizar solo/);
    // The button still works.
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar ahora' }));
    expect(apply).toHaveBeenCalledOnce();
  });
});
