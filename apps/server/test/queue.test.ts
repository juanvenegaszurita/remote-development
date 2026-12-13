import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { QueueCancelledError, TurnQueue } from '../src/agent/queue.js';
import { createRunner } from '../src/agent/runner.js';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Records [key, start, end] of every job to check overlap. */
function tracker() {
  const spans: { key: string; label: string; start: number; end: number }[] = [];
  const job = (key: string, label: string, ms: number) => async () => {
    const start = performance.now();
    await sleep(ms);
    spans.push({ key, label, start, end: performance.now() });
    return label;
  };
  const overlaps = (a: string, b: string) => {
    const x = spans.find((s) => s.label === a);
    const y = spans.find((s) => s.label === b);
    if (!x || !y) throw new Error('missing span');
    return x.start < y.end && y.start < x.end;
  };
  return { spans, job, overlaps };
}

describe('TurnQueue', () => {
  it('runs jobs of the same project one after the other, in order', async () => {
    const queue = new TurnQueue();
    const t = tracker();
    const a = queue.enqueue('p1', t.job('p1', 'a', 60));
    const b = queue.enqueue('p1', t.job('p1', 'b', 10));
    const c = queue.enqueue('p1', t.job('p1', 'c', 10));
    expect([a.position, b.position, c.position]).toEqual([0, 1, 2]);
    expect(queue.isBusy('p1')).toBe(true);
    expect(queue.waiting('p1')).toEqual([b.id, c.id]);
    expect(await Promise.all([a.promise, b.promise, c.promise])).toEqual(['a', 'b', 'c']);
    expect(t.spans.map((s) => s.label)).toEqual(['a', 'b', 'c']);
    expect(t.overlaps('a', 'b') || t.overlaps('b', 'c')).toBe(false);
    expect(queue.isBusy('p1')).toBe(false);
  });

  it('runs different projects in parallel', async () => {
    const queue = new TurnQueue();
    const t = tracker();
    const a = queue.enqueue('p1', t.job('p1', 'a', 80));
    const b = queue.enqueue('p2', t.job('p2', 'b', 80));
    expect([a.position, b.position]).toEqual([0, 0]);
    await Promise.all([a.promise, b.promise]);
    expect(t.overlaps('a', 'b')).toBe(true);
  });

  it('a failing job does not block the next one', async () => {
    const queue = new TurnQueue();
    const failing = queue.enqueue('p1', async () => {
      throw new Error('turn failed');
    });
    const next = queue.enqueue('p1', async () => 'ok');
    await expect(failing.promise).rejects.toThrow('turn failed');
    await expect(next.promise).resolves.toBe('ok');
  });

  it('removes a waiting job but not the running one', async () => {
    const queue = new TurnQueue();
    const running = queue.enqueue('p1', () => sleep(50).then(() => 'first'));
    const waiting = queue.enqueue('p1', async () => 'never');
    expect(queue.remove('p1', running.id)).toBe(false);
    expect(queue.remove('p1', waiting.id)).toBe(true);
    await expect(waiting.promise).rejects.toBeInstanceOf(QueueCancelledError);
    await expect(running.promise).resolves.toBe('first');
    expect(queue.remove('p1', 'unknown')).toBe(false);
  });
});

// Done criterion of F1-06 with real child processes (fake claude).
describe('runner + queue', () => {
  const base = mkdtempSync(join(tmpdir(), 'devpod-queue-'));
  afterAll(() => rmSync(base, { recursive: true, force: true }));
  const runner = createRunner({
    command: [process.execPath, join(import.meta.dirname, 'helpers', 'fake-claude.mjs')],
    env: { PATH: process.env['PATH'] },
  });
  const project = (slug: string) => {
    const dir = join(base, slug);
    mkdirSync(dir, { recursive: true });
    return dir;
  };

  it('two projects in parallel; two messages in the same project are queued', async () => {
    const queue = new TurnQueue();
    const spans: Record<string, { start: number; end: number }> = {};
    const turn = (key: string, label: string, dir: string) =>
      queue.enqueue(key, async () => {
        const start = performance.now();
        const outcome = await runner.runTurn({
          projectDir: dir,
          prompt: 'sleep:400',
          onEvent: () => undefined,
        }).done;
        spans[label] = { start, end: performance.now() };
        return outcome.status;
      });

    const a1 = turn('alpha', 'a1', project('alpha'));
    const a2 = turn('alpha', 'a2', project('alpha'));
    const b1 = turn('beta', 'b1', project('beta'));
    expect([a1.position, a2.position, b1.position]).toEqual([0, 1, 0]);

    expect(await Promise.all([a1.promise, a2.promise, b1.promise])).toEqual([
      'completed',
      'completed',
      'completed',
    ]);
    const span = (label: string) => {
      const value = spans[label];
      if (!value) throw new Error(`missing span ${label}`);
      return value;
    };
    const overlap = (x: string, y: string) =>
      span(x).start < span(y).end && span(y).start < span(x).end;
    expect(overlap('a1', 'b1')).toBe(true);
    expect(overlap('a1', 'a2')).toBe(false);
    expect(span('a2').start).toBeGreaterThanOrEqual(span('a1').end);
  });
});
