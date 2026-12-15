// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { MessageDto } from '@devpod/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { ChatStream } from './chat/ChatStream.js';
import { TokenBanner, tokenWarning } from './components/TokenBanner.js';

afterEach(cleanup);

const token = (daysLeft: number | null) => ({
  claudeToken: { expiresAt: daysLeft === null ? null : '2027-01-01', daysLeft },
  claudeUsage: null,
});

describe('tokenWarning', () => {
  it('speaks only within 30 days of the expiry', () => {
    expect(tokenWarning(token(null).claudeToken)).toBeNull();
    expect(tokenWarning(token(31).claudeToken)).toBeNull();
    expect(tokenWarning(token(30).claudeToken)).toMatch(/vence en 30 días/);
    expect(tokenWarning(token(1).claudeToken)).toMatch(/vence en 1 día\./);
    expect(tokenWarning(token(0).claudeToken)).toMatch(/vence hoy/);
    expect(tokenWarning(token(-3).claudeToken)).toMatch(/venció/);
  });
});

describe('TokenBanner', () => {
  it('shows the warning and can be hidden while the token still works', () => {
    render(<TokenBanner status={token(12)} />);
    expect(screen.getByRole('alert').textContent).toContain('vence en 12 días');
    expect(screen.getByRole('alert').textContent).toContain('claude setup-token');
    fireEvent.click(screen.getByRole('button', { name: 'Ocultar' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('an expired token cannot be hidden; no status, no banner', () => {
    const { rerender } = render(<TokenBanner status={token(-1)} />);
    expect(screen.getByRole('alert').textContent).toContain('venció');
    expect(screen.queryByRole('button', { name: 'Ocultar' })).toBeNull();
    rerender(<TokenBanner status={null} />);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('auth notice in the chat', () => {
  it('shows the server notice of an expired token', () => {
    const notice: MessageDto = {
      id: 1,
      sessionId: 's',
      turnId: 't',
      role: 'system',
      content: {
        kind: 'notice',
        level: 'error',
        code: 'auth_failed',
        message:
          'Claude rechazó el token de la suscripción. Genera uno nuevo con `claude setup-token`.',
      },
      createdAt: '',
    };
    render(<ChatStream messages={[notice]} liveText={null} running={false} queuedCount={0} />);
    expect(screen.getByText(/Claude rechazó el token/)).toBeTruthy();
  });
});
