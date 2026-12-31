/** Every worker of the page and the wallet is started, waited for and given up on in one way. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type HeardWorker, saysKind, startedWorker, type WorkerFailure } from './started-worker.js';

type Listener = (event: { data: unknown; message?: string }) => void;

const aWorker = (listens: () => void = () => undefined) => {
  const on: Record<string, Listener[]> = { message: [], error: [], messageerror: [] };
  const terminate = vi.fn();
  const worker: HeardWorker = {
    addEventListener: (type: string, listener: Listener) => void on[type]!.push(listener),
    terminate
  };
  const tell = (type: string, event: { data?: unknown; message?: string }) => {
    for (const listener of on[type]!) listener({ data: undefined, ...event });
  };
  const failures: WorkerFailure[] = [];
  const heard: unknown[] = [];
  const started = startedWorker(worker, {
    isReady: saysKind('ready'),
    startsWithinMs: 30_000,
    listens: () => {
      listens();
      heard.push('it listens');
    },
    heard: (data) => heard.push(data),
    failed: (failure) => {
      failures.push(failure);
      return new Error(failure.how);
    }
  });
  const outcome = started.ready.then(
    () => 'ready',
    (e: unknown) => (e instanceof Error ? e.message : e)
  );
  return { ...started, says: (data: unknown) => tell('message', { data }), tell, terminate, failures, heard, outcome };
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a worker that is started', () => {
  it('is ready only when it says so, and is heard from then on', async () => {
    const w = aWorker();
    w.says('a word as it loads');
    w.says({ kind: 'ready' });
    w.says({ kind: 'ready' });
    w.says('an answer');
    /* RED WHEN: an ask is posted to a worker still loading, which drops it, or an answer is lost. */
    expect(await w.outcome).toBe('ready');
    expect(w.heard).toEqual(['it listens', 'an answer']);
    await vi.advanceTimersByTimeAsync(60_000);
    /* RED WHEN: a worker that listens is given up on for the time it took to start. */
    expect(w.failures).toEqual([]);
    expect(w.terminate).not.toHaveBeenCalled();
  });

  it.each([
    ['says nothing in its time', () => vi.advanceTimersByTime(30_000), { how: 'did-not-start', said: '' }],
    ['stops', (w) => w.tell('error', { message: 'no such file' }), { how: 'stopped', said: 'no such file' }],
    ['cannot read what it was sent', (w) => w.tell('messageerror', {}), { how: 'unreadable', said: '' }]
  ] satisfies [string, (w: ReturnType<typeof aWorker>) => unknown, Omit<WorkerFailure, 'listened'>][])(
    'that %s before it listens refuses whoever waits, and is ended',
    async (_what, happens, failure) => {
      const w = aWorker();
      happens(w);
      /* RED WHEN: an ask waits for ever on a worker that never listened. */
      expect(await w.outcome).toBe(failure.how);
      expect(w.failures).toEqual([{ ...failure, listened: false }]);
      expect(w.terminate).toHaveBeenCalledTimes(1);
    }
  );

  it('whose word that it listens cannot be taken in is a first failure like any other, before it listened', async () => {
    const w = aWorker(() => {
      throw new Error('nothing to post');
    });
    w.says({ kind: 'ready' });
    await vi.advanceTimersByTimeAsync(60_000);
    /* RED WHEN: a throw as the worker is first given its work leaves every ask waiting for ever, or is told as after it listened. */
    expect(await Promise.race([w.outcome, Promise.resolve().then(() => 'still waiting')])).toBe('stopped');
    expect(w.failures).toEqual([{ how: 'stopped', listened: false, said: 'nothing to post' }]);
    expect(w.terminate).toHaveBeenCalledTimes(1);
    w.says('a late answer');
    expect(w.heard).toEqual([]);
  });

  it('tells its first failure alone, says that it had listened, and is heard no more', () => {
    const w = aWorker();
    w.says({ kind: 'ready' });
    w.tell('error', {});
    w.tell('error', {});
    w.says('a late answer');
    /* RED WHEN: a payment is judged twice, or by a worker already given up on. */
    expect(w.failures).toEqual([{ how: 'stopped', listened: true, said: '' }]);
    expect(w.heard).toEqual(['it listens']);
    expect(w.terminate).toHaveBeenCalledTimes(1);
  });

  it('says nothing of its failures once it was ended', async () => {
    const w = aWorker();
    w.end(new Error('closed'));
    w.tell('error', {});
    w.says({ kind: 'ready' });
    /* RED WHEN: a worker the wallet closed itself is told as one that failed. */
    expect(await w.outcome).toBe('closed');
    expect(w.failures).toEqual([]);
    expect(w.terminate).toHaveBeenCalledTimes(1);
  });
});
