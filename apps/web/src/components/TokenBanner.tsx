import { useState } from 'react';
import { type AppStatus, TOKEN_WARNING_DAYS } from '@devpod/shared';

const RENEW =
  'Un admin puede renovarlo en Configuración → Claude, o generar uno nuevo con claude setup-token y actualizar CLAUDE_CODE_OAUTH_TOKEN y CLAUDE_TOKEN_EXPIRES_AT en Coolify.';

/** Text of the warning, or null when there is nothing to say. */
export function tokenWarning(token: AppStatus['claudeToken']): string | null {
  const { daysLeft } = token;
  if (daysLeft === null || daysLeft > TOKEN_WARNING_DAYS) return null;
  if (daysLeft < 0) return `El token de Claude venció. ${RENEW}`;
  if (daysLeft === 0) return `El token de Claude vence hoy. ${RENEW}`;
  return `El token de Claude vence en ${daysLeft} ${daysLeft === 1 ? 'día' : 'días'}. ${RENEW}`;
}

/** Warning above every screen while the Claude token is close to expiring (F4-05). */
export function TokenBanner({
  status,
  onRenew,
}: {
  status: AppStatus | null;
  /** For admins: opens the page where they sign in with Claude again (F19). */
  onRenew?: (() => void) | undefined;
}) {
  const [hidden, setHidden] = useState<string | null>(null);
  const text = status ? tokenWarning(status.claudeToken) : null;
  if (text === null || hidden === text) return null;
  const expired = (status?.claudeToken.daysLeft ?? 1) <= 0;
  return (
    <div
      role="alert"
      className={`flex items-start gap-3 px-4 py-2 pt-[max(0.5rem,env(safe-area-inset-top))] text-sm ${
        expired ? 'bg-red-950 text-red-100' : 'bg-amber-950 text-amber-100'
      }`}
    >
      <p className="min-w-0 flex-1">{text}</p>
      {onRenew && (
        <button
          type="button"
          onClick={onRenew}
          className="shrink-0 rounded-lg px-2 py-1 font-medium underline"
        >
          Iniciar sesión
        </button>
      )}
      {!expired && (
        <button
          type="button"
          onClick={() => setHidden(text)}
          className="shrink-0 rounded-lg px-2 py-1 underline"
        >
          Ocultar
        </button>
      )}
    </div>
  );
}
