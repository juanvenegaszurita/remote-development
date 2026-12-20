import type { MessageDto, ServerMessage, SessionDto } from '@devpod/shared';
import { describe, expect, it } from 'vitest';
import { chatReducer, initialChatState, type ChatState } from './state.js';

const session: SessionDto = {
  id: 's1',
  projectId: 'p1',
  title: null,
  status: 'idle',
  provider: 'claude',
  claudeSessionId: null,
  createdAt: '2026-12-13T00:00:00Z',
  lastTurnAt: null,
};
let nextId = 1;
const msg = (partial: Partial<MessageDto> & Pick<MessageDto, 'role' | 'content'>): MessageDto => ({
  id: nextId++,
  sessionId: 's1',
  turnId: 't1',
  createdAt: '2026-12-13T00:00:00Z',
  ...partial,
});
const run = (frames: ServerMessage[], from: ChatState = initialChatState) =>
  frames.reduce(chatReducer, from);
const delta = (text: string, turnId = 't1'): ServerMessage => ({
  type: 'stream',
  turnId,
  event: { type: 'text_delta', messageId: 'm1', text },
});

describe('chat state', () => {
  it('streams text live, then swaps it for the stored message', () => {
    nextId = 1;
    const user = msg({ role: 'user', content: { kind: 'text', text: 'hola' } });
    let state = run([
      { type: 'snapshot', session, messages: [], runningTurnId: null },
      { type: 'message', message: user },
      { type: 'turn_queued', turnId: 't1', position: 0 },
      { type: 'turn_started', turnId: 't1' },
      delta('Hola, '),
      delta('¿qué hago?'),
    ]);
    expect(state.runningTurnId).toBe('t1');
    expect(state.session?.status).toBe('running');
    expect(state.live).toEqual({ turnId: 't1', text: 'Hola, ¿qué hago?' });

    const assistant = msg({
      role: 'assistant',
      content: { kind: 'text', text: 'Hola, ¿qué hago?' },
    });
    const tool = msg({
      role: 'tool',
      content: {
        kind: 'tool',
        toolUseId: 'u1',
        name: 'Bash',
        summary: 'ls',
        input: {},
        result: null,
      },
    });
    state = run(
      [
        { type: 'message', message: assistant },
        { type: 'message', message: tool },
      ],
      state,
    );
    expect(state.live?.text).toBe('');
    expect(state.messages.map((m) => m.content.kind)).toEqual(['text', 'text', 'tool']);

    // The tool result updates the same message and keeps the live text.
    state = run([delta('Listo')], state);
    state = run(
      [
        {
          type: 'message',
          message: {
            ...tool,
            content: {
              ...tool.content,
              result: { isError: false, output: 'a', truncated: false },
            } as MessageDto['content'],
          },
        },
      ],
      state,
    );
    expect(state.messages).toHaveLength(3);
    expect(state.messages[2]?.content).toMatchObject({ result: { output: 'a' } });
    expect(state.live?.text).toBe('Listo');

    state = run(
      [
        {
          type: 'turn_finished',
          turnId: 't1',
          outcome: { status: 'completed', exitCode: 0, claudeSessionId: 'c1' },
        },
      ],
      state,
    );
    expect(state.runningTurnId).toBeNull();
    expect(state.live).toBeNull();
    expect(state.session).toMatchObject({ status: 'idle', claudeSessionId: 'c1' });
  });

  it('tracks queued turns and ignores events of other turns', () => {
    let state = run([
      { type: 'snapshot', session, messages: [], runningTurnId: 'tA' },
      { type: 'turn_queued', turnId: 'tB', position: 1 },
      delta('de otro turno', 'tX'),
    ]);
    expect(state.queued).toEqual({ tB: 1 });
    expect(state.live).toBeNull();
    state = run(
      [
        {
          type: 'turn_finished',
          turnId: 'tA',
          outcome: { status: 'stopped', exitCode: null, claudeSessionId: null },
        },
        { type: 'turn_started', turnId: 'tB' },
      ],
      state,
    );
    expect(state.queued).toEqual({});
    expect(state.runningTurnId).toBe('tB');
  });

  it('marks the session as failed and keeps socket errors until dismissed', () => {
    let state = run([
      { type: 'snapshot', session, messages: [], runningTurnId: null },
      { type: 'turn_started', turnId: 't1' },
      {
        type: 'turn_finished',
        turnId: 't1',
        outcome: { status: 'sandbox_unavailable', exitCode: 1, claudeSessionId: null },
      },
      { type: 'error', code: 'invalid_message', message: 'Mensaje inválido.' },
    ]);
    expect(state.session?.status).toBe('error');
    expect(state.error).toBe('Mensaje inválido.');
    state = chatReducer(state, { type: 'dismiss_error' });
    expect(state.error).toBeNull();
  });

  it('a new snapshot (reconnect) replaces everything', () => {
    const state = run([
      { type: 'snapshot', session, messages: [], runningTurnId: null },
      { type: 'turn_started', turnId: 't1' },
      delta('parcial'),
      {
        type: 'snapshot',
        session: { ...session, status: 'running' },
        messages: [],
        runningTurnId: 't1',
      },
    ]);
    expect(state.live).toBeNull();
    expect(state.runningTurnId).toBe('t1');
  });
});
