import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StreamEvent } from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCursorRunner } from '../src/agent/cursorRunner.js';

const FAKE = join(import.meta.dirname, 'helpers', 'fake-cursor-agent.mjs');

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'devpod-cursor-stall-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A runner whose timers are short, so the stuck cases end in a moment. */
const runner = (extra: Parameters<typeof createCursorRunner>[0] = {}) =>
  createCursorRunner({
    command: [process.execPath, FAKE],
    env: { PATH: process.env['PATH'], HOME: dir },
    stopGraceMs: 200,
    killGraceMs: 200,
    checkMs: 20,
    ...extra,
  });

const run = async (prompt: string, options: Parameters<typeof runner>[0] = {}) => {
  const events: StreamEvent[] = [];
  const started = Date.now();
  const handle = runner(options).runTurn({
    projectDir: dir,
    prompt,
    onEvent: (event) => events.push(event),
  });
  const outcome = await handle.done;
  return { events, outcome, took: Date.now() - started, handle };
};

describe('a Cursor CLI that gets stuck (F31)', () => {
  it('closes the process that does not leave after answering, and the turn is completed', async () => {
    const { events, outcome } = await run('HANGEND', { afterResultMs: 150 });
    expect(outcome.status).toBe('completed');
    expect(outcome.result).not.toBeNull();
    expect(events.some((event) => event.type === 'turn_result')).toBe(true);
  });

  it('a to-do list tool that never finishes cuts the turn and says what happened', async () => {
    const { events, outcome, took } = await run('TODOSTALL', { todoStallMs: 150 });
    // The tool card did start, and the turn did not wait for the 30 minutes.
    expect(events.find((event) => event.type === 'tool_use')).toMatchObject({
      name: 'UpdateTodos',
    });
    expect(took).toBeLessThan(5_000);
    expect(outcome.status).toBe('failed');
    expect(outcome.error).toMatch(/UpdateTodos/);
    expect(outcome.error).toMatch(/continúa/);
  });

  it('a CLI that says nothing for too long is cut', async () => {
    const { outcome, took } = await run('SLEEP', { idleMs: 200 });
    expect(took).toBeLessThan(5_000);
    expect(outcome.status).toBe('failed');
    expect(outcome.error).toMatch(/dejó de responder/);
  });

  it('a normal turn is not touched by any of it', async () => {
    const { outcome } = await run('Explica este repo', {
      todoStallMs: 50,
      idleMs: 100,
      afterResultMs: 50,
    });
    expect(outcome.status).toBe('completed');
    expect(outcome.error).toBeUndefined();
  });

  it('the Stop button still says stopped, not failed', async () => {
    const events: StreamEvent[] = [];
    const handle = runner({ idleMs: 60_000 }).runTurn({
      projectDir: dir,
      prompt: 'SLEEP',
      onEvent: (event) => events.push(event),
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    handle.stop();
    expect((await handle.done).status).toBe('stopped');
  });
});
