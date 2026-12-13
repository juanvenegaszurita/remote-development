import { randomUUID } from 'node:crypto';

export interface QueuedJob<T> {
  id: string;
  /** 0 = running now, 1 = next, ... at the time it was enqueued. */
  position: number;
  /** Settles with the job's result; rejects with QueueCancelledError if removed. */
  promise: Promise<T>;
}

export class QueueCancelledError extends Error {
  override name = 'QueueCancelledError';
}

interface Entry {
  id: string;
  run: () => Promise<void>;
  cancel: () => void;
}

/**
 * One FIFO queue per key (project id): jobs of the same project run one at a time,
 * different projects run in parallel.
 */
export class TurnQueue {
  private readonly pending = new Map<string, Entry[]>();
  private readonly running = new Map<string, string>();

  enqueue<T>(key: string, job: () => Promise<T>): QueuedJob<T> {
    const id = randomUUID();
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const entry: Entry = {
      id,
      run: async () => {
        try {
          resolve(await job());
        } catch (error) {
          reject(error);
        }
      },
      cancel: () => reject(new QueueCancelledError('removed from the queue')),
    };

    const list = this.pending.get(key) ?? [];
    list.push(entry);
    this.pending.set(key, list);
    const position = list.length - 1 + (this.running.has(key) ? 1 : 0);
    this.drain(key);
    return { id, position, promise };
  }

  /** Removes a job that has not started. Returns false if it is running or unknown. */
  remove(key: string, id: string): boolean {
    const list = this.pending.get(key);
    const index = list?.findIndex((entry) => entry.id === id) ?? -1;
    if (!list || index < 0) return false;
    const [entry] = list.splice(index, 1);
    entry?.cancel();
    return true;
  }

  isBusy(key: string): boolean {
    return this.running.has(key);
  }

  runningJob(key: string): string | undefined {
    return this.running.get(key);
  }

  /** Ids waiting for this key, in order. */
  waiting(key: string): string[] {
    return (this.pending.get(key) ?? []).map((entry) => entry.id);
  }

  private drain(key: string): void {
    if (this.running.has(key)) return;
    const list = this.pending.get(key);
    const next = list?.shift();
    if (!next) {
      this.pending.delete(key);
      return;
    }
    this.running.set(key, next.id);
    void next.run().finally(() => {
      this.running.delete(key);
      this.drain(key);
    });
  }
}
