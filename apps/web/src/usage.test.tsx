// @vitest-environment happy-dom
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { AppStatus } from '@devpod/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetText, UsagePanel } from './components/UsagePanel.js';
import { useAppStatus } from './hooks/useAppStatus.js';
import { notifyUsage } from './projectEvents.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// Local times: what the person reads is in their own time zone.
const now = new Date(2026, 11, 15, 18, 0);
const seconds = (date: Date) => date.getTime() / 1000;
const tonight = seconds(new Date(2026, 11, 15, 22, 40));
const thursday = seconds(new Date(2026, 11, 17, 22, 0));

const status = (five: number, resetsAt = tonight): AppStatus => ({
  claudeToken: { expiresAt: null, daysLeft: null },
  claudeUsage: {
    fiveHour: { utilization: five, resetsAt },
    sevenDay: { utilization: 0.54, resetsAt: thursday },
    updatedAt: now.toISOString(),
  },
});

describe('UsagePanel', () => {
  it('shows both windows with their percentage and reset time', () => {
    render(<UsagePanel status={status(0.02)} now={now} />);
    const session = screen.getByRole('progressbar', { name: 'Sesión (5 h)' });
    const week = screen.getByRole('progressbar', { name: 'Semanal (7 días)' });
    expect(session.getAttribute('aria-valuenow')).toBe('2');
    expect(week.getAttribute('aria-valuenow')).toBe('54');
    expect(screen.getByText('54%')).toBeTruthy();
    expect(screen.getByText('Se reinicia a las 22:40')).toBeTruthy();
    expect(resetText(thursday, now)).toMatch(/^Se reinicia el jue.*17.*dic.*22:00$/);
  });

  it('a window that is over counts as empty', () => {
    render(<UsagePanel status={status(0.8, seconds(now) - 60)} now={now} />);
    expect(screen.getByText('0%')).toBeTruthy();
    expect(screen.getByText('Ya se reinició')).toBeTruthy();
  });

  it('says when there is no data yet, and nothing while loading', () => {
    const { rerender } = render(<UsagePanel status={{ ...status(0), claudeUsage: null }} />);
    expect(screen.getByText(/después del próximo mensaje/)).toBeTruthy();
    rerender(<UsagePanel status={null} />);
    expect(screen.queryByText('Uso')).toBeNull();
  });
});

describe('useAppStatus', () => {
  it('reloads when a turn reports its use', async () => {
    let five = 0.02;
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json(status(five))));
    const { result } = renderHook(() => useAppStatus());
    await waitFor(() => expect(result.current?.claudeUsage?.fiveHour?.utilization).toBe(0.02));
    five = 0.05;
    act(() => notifyUsage());
    await waitFor(() => expect(result.current?.claudeUsage?.fiveHour?.utilization).toBe(0.05));
  });
});
