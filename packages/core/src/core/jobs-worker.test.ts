// The queue across a thread boundary. A message channel can lose errors, deliver late or out of order, and stop when the
// other side dies; each would show as a spinner that never stops.
import { describe, expect, it } from 'vitest';

import { type Job, JobQueue, type JobRunner, MemoryJobStore } from './jobs.js';
import { changeReporter, directPorts, emitterPort, JobClient, serveJobs, webPort } from './jobs-worker.js';

let seq = 0;
const hasId = (m: unknown): m is { id: number } =>
  typeof m === 'object' && m !== null && 'id' in m && typeof m.id === 'number';
const wire = (over: Partial<JobRunner> = {}) => {
  const [hostPort, workerPort] = directPorts();
  const store = new MemoryJobStore();
  const queue = new JobQueue(
    { prove: async () => ({ proof: 'PROOF' }), submit: async () => ({ txRef: 'tx_1' }), ...over },
    {
      store,
      now: () => new Date(1_700_000_000_000 + seq++ * 1000),
      newId: () => `job_${seq++}`,
      onChange: changeReporter(workerPort)
    }
  );
  serveJobs(queue, workerPort);
  return { client: new JobClient(hostPort), queue, store };
};

const work = { accountId: 'acc_1', kind: 'approve' as const, signerId: 'sgn_1' };

describe('JobClient over a port', () => {
  it('enqueues across the boundary and gets the durable job back', async () => {
    const { client, store } = wire();
    const job = await client.enqueue(work);
    expect(job.state).toBe('queued');
    // On the worker's storage, not the host's — the host keeps nothing.
    expect((await store.list())[0]?.id).toBe(job.id);
  });

  it('drives a job to settled and reports it', async () => {
    const { client } = wire();
    const job = await client.enqueue(work);
    await client.drain();
    const done = await client.get(job.id);
    expect(done!.state).toBe('settled');
    expect(done!.txRef).toBe('tx_1');
  });

  it('pushes every transition to the host, unasked', async () => {
    // Optimistic state and notifications both subscribe to this one stream. If changes came only in response to
    // polling, the page would show stale states between polls.
    const { client } = wire();
    const seen: string[] = [];
    client.onChange((j) => seen.push(j.state));
    await client.enqueue(work);
    await client.drain();
    expect(seen).toEqual(['queued', 'proving', 'proven', 'submitting', 'settled']);
  });

  it('unsubscribing actually stops the updates', async () => {
    const { client } = wire();
    const seen: string[] = [];
    const off = client.onChange((j) => seen.push(j.state));
    await client.enqueue(work);
    off();
    await client.drain();
    expect(seen).toEqual(['queued']);
  });

  it('carries a failure across as a rejection, with the reason intact', async () => {
    // An error thrown inside a Worker never reaches the page, so a failure travels as an ordinary message, and its
    // text must survive: it is what tells a person what to do.
    const { client } = wire();
    await expect(client.cancel('nope')).rejects.toThrow(/no job nope/);
  });

  it('preserves the interrupted-submission warning word for word', async () => {
    // The one message here that is money. Flattened to "worker error", it would have a person retry a payment that
    // may already have settled.
    const [hostPort, workerPort] = directPorts();
    const store = new MemoryJobStore();
    await store.put({
      id: 'job_flight',
      accountId: 'acc_1',
      kind: 'approve',
      signerId: 'sgn_1',
      payload: {},
      state: 'submitting',
      attempts: 1,
      createdAt: 'x',
      updatedAt: 'x'
    });
    const queue = new JobQueue(
      { prove: async () => ({ proof: 'P' }), submit: async () => ({ txRef: 't' }) },
      { store, onChange: changeReporter(workerPort) }
    );
    serveJobs(queue, workerPort);
    const client = new JobClient(hostPort);

    await client.drain();
    const done = await client.get('job_flight');
    expect(done!.state).toBe('failed');
    expect(done!.error).toMatch(/may have settled/i);
  });

  it('a rejected call does not poison the ones after it', async () => {
    // One signer's bad request must not take down the page for everything else.
    const { client } = wire();
    await expect(client.cancel('nope')).rejects.toThrow();
    const job = await client.enqueue(work);
    expect(job.state).toBe('queued');
  });

  it('matches replies to their own calls when they come back OUT OF ORDER', async () => {
    // A `drain` can take two minutes while a `get` beside it returns at once; without correlation ids each call would
    // get another's job. The worker is faked because a real one happens to answer in order, which proves nothing.
    const [hostPort, workerPort] = directPorts();
    const asked: number[] = [];
    workerPort.onMessage((m) => {
      if (!hasId(m)) throw new Error('a request came with no id');
      asked.push(m.id);
      if (asked.length < 3) return; // hold everything until all three arrive
      for (const id of [...asked].reverse()) {
        workerPort.postMessage({ kind: 'ok', id, value: { id: `job_${id}` } });
      }
    });

    const client = new JobClient(hostPort);
    const [a, b, c] = await Promise.all([client.get('a'), client.get('b'), client.get('c')]);
    expect([a, b, c].map((j) => j!.id)).toEqual(['job_1', 'job_2', 'job_3']);
  });

  it('gives every job in a batch its own identity', async () => {
    const { client } = wire();
    const [a, b, c] = await Promise.all([
      client.enqueue({ ...work, payload: { n: 1 } }),
      client.enqueue({ ...work, payload: { n: 2 } }),
      client.enqueue({ ...work, payload: { n: 3 } })
    ]);
    expect([a.payload.n, b.payload.n, c.payload.n]).toEqual([1, 2, 3]);
    expect(new Set([a.id, b.id, c.id]).size).toBe(3);
  });

  it('ignores a reply it is not waiting for instead of crashing', async () => {
    // Late replies after a timeout, and duplicates, are ordinary on a channel.
    const [hostPort, workerPort] = directPorts();
    const queue = new JobQueue(
      { prove: async () => ({ proof: 'P' }), submit: async () => ({ txRef: 't' }) },
      { store: new MemoryJobStore() }
    );
    serveJobs(queue, workerPort);
    const client = new JobClient(hostPort);

    workerPort.postMessage({ kind: 'ok', id: 999, value: 'stray' });
    workerPort.postMessage({ kind: 'error', id: 998, message: 'stray' });
    workerPort.postMessage('not even a message');
    await new Promise((r) => setTimeout(r, 5));
    // Still working.
    expect(await client.pending()).toEqual([]);
  });

  it('rejects everything outstanding when the worker dies', async () => {
    const [hostPort] = directPorts(); // nothing serving the other end
    const client = new JobClient(hostPort);
    // A promise that never settles is a spinner that never stops. The jobs are safe on disk and a new worker resumes
    // them, but the page has to be told.
    const call = client.enqueue(work);
    client.fail('the background worker stopped unexpectedly');
    await expect(call).rejects.toThrow(/stopped unexpectedly/);
  });

  it('refuses new work once it knows the worker is gone', async () => {
    // Accepting it would be a lie: nothing would ever run it.
    const [hostPort] = directPorts();
    const client = new JobClient(hostPort);
    client.fail('the background worker stopped unexpectedly');
    await expect(client.enqueue(work)).rejects.toThrow(/stopped unexpectedly/);
  });

  it('answers an unknown request instead of leaving the caller hanging', async () => {
    /*
     * A cached page talking to a newer worker is normal, not impossible.
     * Silence would hang it; an error at least says what happened.
     */
    const [hostPort, workerPort] = directPorts();
    const queue = new JobQueue(
      { prove: async () => ({ proof: 'P' }), submit: async () => ({ txRef: 't' }) },
      { store: new MemoryJobStore() }
    );
    serveJobs(queue, workerPort);

    const answer = new Promise<unknown>((resolve) => hostPort.onMessage(resolve));
    hostPort.postMessage({ kind: 'somethingNewer', id: 7 });
    const res = await answer;
    expect(res).toMatchObject({ kind: 'error', id: 7, message: expect.stringMatching(/different version/) });
  });

  it('only sends what a real channel could clone', async () => {
    // `directPorts` structured-clones on purpose: a test that passed object references would pass here and fail in a
    // browser.
    const { client } = wire();
    const job = await client.enqueue({ ...work, payload: { amount: 235_000 } });
    expect(job.payload).toEqual({ amount: 235_000 });
  });

  it('delivers asynchronously, like a real channel', async () => {
    // Synchronous delivery would let ordering bugs hide behind a guarantee no
    // browser gives.
    const [a, b] = directPorts();
    const seen: unknown[] = [];
    b.onMessage((m) => seen.push(m));
    a.postMessage({ kind: 'ping' });
    expect(seen).toEqual([]);
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toEqual([{ kind: 'ping' }]);
  });
});

describe('port adapters', () => {
  it('wraps a browser-shaped target', async () => {
    const listeners: ((e: { data: unknown }) => void)[] = [];
    const posted: unknown[] = [];
    const port = webPort({
      postMessage: (m) => posted.push(m),
      addEventListener: (_t, l) => listeners.push(l)
    });
    const seen: unknown[] = [];
    port.onMessage((m) => seen.push(m));
    port.postMessage('out');
    listeners[0]?.({ data: 'in' });
    expect(posted).toEqual(['out']);
    expect(seen).toEqual(['in']); // unwrapped from the event, not the event itself
  });

  it('wraps a Node-shaped target', async () => {
    const listeners: ((d: unknown) => void)[] = [];
    const posted: unknown[] = [];
    const port = emitterPort({
      postMessage: (m) => posted.push(m),
      on: (_t, l) => listeners.push(l)
    });
    const seen: unknown[] = [];
    port.onMessage((m) => seen.push(m));
    port.postMessage('out');
    listeners[0]?.('in');
    expect(posted).toEqual(['out']);
    expect(seen).toEqual(['in']);
  });
});

describe('the reason the queue lives on one side only', () => {
  it('the host holds no state that could disagree with the worker', async () => {
    // Two queues over one store would each read, decide and write, and the second write would erase the first. So
    // `get` must reflect the worker, always, even where a local cache would be faster.
    const { client, queue } = wire();
    const job = await client.enqueue(work);

    // Something else moved it, without the host being involved.
    await queue.drain();

    expect((await client.get(job.id))!.state).toBe('settled');
  });

  it('a fresh client sees work the previous one left behind', async () => {
    // A reloaded page. Nothing is handed over; it is all read back.
    const [hostPort, workerPort] = directPorts();
    const store = new MemoryJobStore();
    const queue = new JobQueue(
      { prove: async () => ({ proof: 'P' }), submit: async () => ({ txRef: 't' }) },
      { store, newId: () => `job_${seq++}`, onChange: changeReporter(workerPort) }
    );
    serveJobs(queue, workerPort);

    const first = new JobClient(hostPort);
    const job = await first.enqueue(work);
    first.fail('page reloaded');

    const second = new JobClient(hostPort);
    expect((await second.pending()).map((j) => j.id)).toEqual([job.id]);
  });
});

describe('the drain guard survives the boundary', () => {
  it('reports a store that is not saving progress rather than hanging', async () => {
    // In a Worker this failure is invisible from the page, as the thread just spins, so the error reaching the host is
    // the only way anyone finds out.
    const stuck: Job = {
      id: 'job_stuck',
      accountId: 'acc_1',
      kind: 'approve',
      signerId: 'sgn_1',
      payload: {},
      state: 'queued',
      attempts: 0,
      createdAt: 'x',
      updatedAt: 'x'
    };
    const [hostPort, workerPort] = directPorts();
    const queue = new JobQueue(
      { prove: async () => ({ proof: 'P' }), submit: async () => ({ txRef: 't' }) },
      {
        store: {
          list: async () => [{ ...stuck }],
          put: () => Promise.resolve(),
          // Always granted: the subject is a store that does not save. A claim that refused would end the drain with no
          // error, the one outcome this case exists to rule out.
          claim: async () => ({ ...stuck }),
          // Accepted every time: the subject is a store that does not SAVE, and a
          // write that refused would end the drain quietly instead of loudly.
          writeHeld: async () => true
        },
        onChange: changeReporter(workerPort)
      }
    );
    serveJobs(queue, workerPort);
    const client = new JobClient(hostPort);

    await expect(client.drain()).rejects.toThrow(/not saving progress/);
  });
});
