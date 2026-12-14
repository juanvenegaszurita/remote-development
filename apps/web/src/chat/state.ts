import type { MessageDto, ServerMessage, SessionDto } from '@devpod/shared';

export interface ChatState {
  session: SessionDto | null;
  /** Stored messages, by id (a tool message is replaced when its result arrives). */
  messages: MessageDto[];
  runningTurnId: string | null;
  /** Turns waiting in the project's queue, with how many are ahead. */
  queued: Record<string, number>;
  /** Text of the running turn that is streaming and not stored yet. */
  live: { turnId: string; text: string } | null;
  error: string | null;
}

export const initialChatState: ChatState = {
  session: null,
  messages: [],
  runningTurnId: null,
  queued: {},
  live: null,
  error: null,
};

export type ChatAction = ServerMessage | { type: 'dismiss_error' };

function upsert(messages: MessageDto[], message: MessageDto): [MessageDto[], boolean] {
  const index = messages.findIndex((m) => m.id === message.id);
  if (index !== -1) {
    const next = messages.slice();
    next[index] = message;
    return [next, false];
  }
  const next = [...messages, message];
  // Frames arrive in order, but keep the invariant if they ever do not.
  if (messages.length > 0 && (messages.at(-1)?.id ?? 0) > message.id)
    next.sort((a, b) => a.id - b.id);
  return [next, true];
}

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case 'snapshot':
      return {
        ...initialChatState,
        session: action.session,
        messages: action.messages,
        runningTurnId: action.runningTurnId,
      };
    case 'turn_queued':
      return action.position > 0
        ? { ...state, queued: { ...state.queued, [action.turnId]: action.position } }
        : state;
    case 'turn_started': {
      const queued = Object.fromEntries(
        Object.entries(state.queued).filter(([turnId]) => turnId !== action.turnId),
      );
      return {
        ...state,
        queued,
        runningTurnId: action.turnId,
        live: { turnId: action.turnId, text: '' },
        session: state.session && { ...state.session, status: 'running' },
      };
    }
    case 'stream':
      if (action.event.type !== 'text_delta' || state.live?.turnId !== action.turnId) return state;
      return { ...state, live: { ...state.live, text: state.live.text + action.event.text } };
    case 'message': {
      const [messages, inserted] = upsert(state.messages, action.message);
      // The server stores the streamed text before anything else of the turn: start over.
      const flushes =
        inserted && action.message.role !== 'user' && state.live?.turnId === action.message.turnId;
      return {
        ...state,
        messages,
        live: flushes && state.live ? { ...state.live, text: '' } : state.live,
      };
    }
    case 'turn_finished': {
      if (state.runningTurnId !== action.turnId) return state;
      const failed =
        action.outcome.status === 'failed' || action.outcome.status === 'sandbox_unavailable';
      return {
        ...state,
        runningTurnId: null,
        live: null,
        session: state.session && {
          ...state.session,
          status: failed ? 'error' : 'idle',
          claudeSessionId: action.outcome.claudeSessionId ?? state.session.claudeSessionId,
        },
      };
    }
    case 'diff_updated':
    case 'deploy_status':
    case 'workflow_updated':
      // Not chat state: useSession hands them to the changes and preview panels.
      return state;
    case 'error':
      return { ...state, error: action.message };
    case 'dismiss_error':
      return { ...state, error: null };
  }
}
