import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StreamEvent } from '@devpod/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { StreamParser } from '../src/agent/parser.js';
import { createRunner } from '../src/agent/runner.js';
import { openDatabase } from '../src/db/index.js';
import { createUsageStore } from '../src/status/usage.js';

const FAKE = join(import.meta.dirname, 'helpers', 'fake-claude.mjs');
type RateLimit = Extract<StreamEvent, { type: 'rate_limit' }>;

const event = (windows: RateLimit['windows']): RateLimit => ({
  type: 'rate_limit',
  status: 'allowed',
  rateLimitType: 'five_hour',
  resetsAt: 100,
  utilization: windows.fiveHour?.utilization ?? null,
  windows,
});

describe('usage of the subscription', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'devpod-usage-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('keeps the last report across restarts, and a missing window keeps its value', () => {
    const file = join(dir, 'db.sqlite');
    const now = () => new Date('2026-12-15T12:00:00Z');
    const db = openDatabase(file);
    const store = createUsageStore(db, now);
    expect(store.get()).toBeNull();
    store.record(event({ fiveHour: null, sevenDay: null }));
    expect(store.get()).toBeNull();
    store.record(
      event({
        fiveHour: { utilization: 0.02, resetsAt: 100 },
        sevenDay: { utilization: 0.54, resetsAt: 200 },
      }),
    );
    store.record(event({ fiveHour: { utilization: 0.03, resetsAt: 100 }, sevenDay: null }));
    db.close();

    const reopened = openDatabase(file);
    expect(createUsageStore(reopened).get()).toEqual({
      fiveHour: { utilization: 0.03, resetsAt: 100 },
      sevenDay: { utilization: 0.54, resetsAt: 200 },
      updatedAt: '2026-12-15T12:00:00.000Z',
    });
    reopened.close();
  });

  it('every turn of the runner reports it', async () => {
    const db = openDatabase(join(dir, 'db.sqlite'));
    const store = createUsageStore(db);
    const runner = createRunner({
      command: [process.execPath, FAKE],
      env: { PATH: process.env['PATH'] },
      onRateLimit: (report) => store.record(report),
    });
    await runner.runTurn({
      projectDir: dir,
      prompt: 'replay:explain-repo.jsonl',
      onEvent: () => undefined,
    }).done;
    expect(store.get()?.sevenDay?.resetsAt).toBe(1797555600);
    expect(store.get()?.fiveHour?.utilization).toBeGreaterThan(0);
    db.close();
  });

  it('an odd window does not lose the event', () => {
    const line = JSON.stringify({
      type: 'rate_limit_event',
      rate_limit_info: {
        status: 'allowed',
        unifiedWindows: { five_hour: 'nope', seven_day: { utilization: 0.5 } },
      },
    });
    expect(new StreamParser().parseLine(line)).toMatchObject([
      {
        type: 'rate_limit',
        windows: { fiveHour: null, sevenDay: { utilization: 0.5, resetsAt: null } },
      },
    ]);
  });
});
