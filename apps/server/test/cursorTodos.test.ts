import { describe, expect, it } from 'vitest';
import { CursorStreamParser } from '../src/agent/cursorParser.js';

const todos = [
  { id: '1', content: 'Leer el repo', status: 'completed' },
  { id: '2', content: 'Escribir la prueba', status: 'in_progress' },
];
const line = (value: unknown) => JSON.stringify(value);

describe('Cursor todo list tool', () => {
  it('updateTodosToolCall: a card that starts and finishes', () => {
    const parser = new CursorStreamParser();
    const started = parser.parseLine(
      line({
        type: 'tool_call',
        subtype: 'started',
        call_id: 't1',
        tool_call: { updateTodosToolCall: { args: { todos, merge: false } } },
      }),
    );
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ type: 'tool_use', toolUseId: 't1', name: 'UpdateTodos' });
    const completed = parser.parseLine(
      line({
        type: 'tool_call',
        subtype: 'completed',
        call_id: 't1',
        tool_call: {
          updateTodosToolCall: { args: { todos }, result: { success: { todos, totalCount: 2 } } },
        },
      }),
    );
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({ type: 'tool_result', toolUseId: 't1', isError: false });
    expect(parser.warnings).toEqual([]);
  });

  it('the generic function shape, with the arguments as a JSON string', () => {
    const parser = new CursorStreamParser();
    const events = parser.parseLine(
      line({
        type: 'tool_call',
        subtype: 'started',
        call_id: 't2',
        tool_call: { function: { name: 'updateTodos', arguments: JSON.stringify({ todos }) } },
      }),
    );
    expect(events[0]).toMatchObject({ type: 'tool_use', name: 'updateTodos' });
  });

  it('a finished call whose result is empty or odd still closes its card', () => {
    for (const result of [undefined, null, {}, 'listo', { success: {} }, { rejected: {} }]) {
      const parser = new CursorStreamParser();
      parser.parseLine(
        line({
          type: 'tool_call',
          subtype: 'started',
          call_id: 't3',
          tool_call: { updateTodosToolCall: { args: { todos } } },
        }),
      );
      const done = parser.parseLine(
        line({
          type: 'tool_call',
          subtype: 'completed',
          call_id: 't3',
          tool_call: { updateTodosToolCall: { args: { todos }, result } },
        }),
      );
      expect(
        done.map((e) => e.type),
        JSON.stringify(result),
      ).toEqual(['tool_result']);
    }
  });

  it('a completed event that arrives without having seen the start opens and closes the card', () => {
    const parser = new CursorStreamParser();
    const events = parser.parseLine(
      line({
        type: 'tool_call',
        subtype: 'completed',
        call_id: 't4',
        tool_call: { updateTodosToolCall: { args: { todos }, result: { success: {} } } },
      }),
    );
    expect(events.map((e) => e.type)).toEqual(['tool_use', 'tool_result']);
  });
});
