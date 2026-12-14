import type { PushPayload } from '@devpod/shared';
import type { TurnStatus } from '../agent/runner.js';

const bodies: Record<TurnStatus, string> = {
  completed: 'Claude terminó. Revisa la respuesta y los cambios.',
  failed: 'El turno falló. Abre el chat para ver el motivo.',
  stopped: 'El turno se detuvo.',
  sandbox_unavailable: 'El sandbox del pod no arrancó: el turno se cortó.',
};

/**
 * The notice of a finished turn. It travels through Google's or Apple's push service
 * (encrypted end to end), so it says only which project and how it ended: no text of the chat.
 */
export function turnNotice(
  projectId: string,
  projectName: string,
  status: TurnStatus,
): PushPayload {
  return {
    title: projectName,
    body: bodies[status],
    url: `#/p/${encodeURIComponent(projectId)}/chat`,
    tag: `turn-${projectId}`,
  };
}
