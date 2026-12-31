import * as Ledger from '@midnightntwrk/ledger-v9';
import * as accountModule from 'vaults-contracts/account';
import { RefusedBecause } from 'vaults-core/core/refused-because.js';
import type { NoteEvents } from 'vaults-core/midnight/note-index.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PROOF_CEILING_MS } from './proof-ceiling.js';
import { ProofServerFailed, proofServerFailureOf } from './proof-server-failed.js';
import { SERVICE_READ_BOUND_MS } from './read-bound.js';
import { workerDepsWith } from './testing/a-worker-built-with-only-what-a-test-hands-it.js';
import type { VaultChainSource } from './vault-on-chain-here.js';
import { type VaultAsk, VaultAskFailed, vaultBuilderOnWorkers, vaultBuilderOver } from './vault-worker-client.js';
import { provingToldOf, startVaultWorker, type WorkerDeps } from './vault-worker-entry.js';
/*
 * The page's side of the vault worker, over a worker that does nothing on its
 * own: each test says what the worker says, and when. Time is the fake clock's.
 */
const NET = 'undeployed';
type Listener = (event: { data: unknown; message?: string }) => void;
type AskListener = (event: { readonly data: VaultAsk }) => void;
type Message = Record<string, unknown>;
const isMessage = (m: unknown): m is Message => typeof m === 'object' && m !== null;
const isAsk = (m: unknown): m is VaultAsk => isMessage(m) && typeof m.id === 'number' && typeof m.ask === 'string';
/** A transaction nothing has proved yet, for a prover that is handed one. */
const anUnprovenTx = () => Ledger.Transaction.fromParts(NET);
/** The failure an ask ended with. @throws unless it is the page's own. */
const askFailure = (e: unknown): VaultAskFailed => {
  if (!(e instanceof VaultAskFailed)) throw new Error('the ask did not end with a VaultAskFailed');
  return e;
};
const errorOf = (e: unknown): Error => {
  if (!(e instanceof Error)) throw new Error('the ask did not end with an error');
  return e;
};
interface FakeWorker {
  posted: Message[];
  terminated: boolean;
  addEventListener(type: string, l: Listener): void;
  removeEventListener(type: string, l: Listener): void;
  postMessage(m: unknown): void;
  terminate(): void;
  says(data: unknown): void;
  fails(type: 'error' | 'messageerror'): void;
  answers(i?: number, value?: string): void;
}
const aWorker = (): FakeWorker => {
  const on: Record<string, Listener[]> = { message: [], error: [], messageerror: [] };
  const w: FakeWorker = {
    posted: [],
    terminated: false,
    addEventListener: (type: string, l: Listener) => {
      on[type]!.push(l);
    },
    removeEventListener: (type: string, l: Listener) => {
      on[type] = on[type]!.filter((x) => x !== l);
    },
    postMessage: (m: unknown) => {
      if (!isMessage(m)) throw new Error('the page posted something that is not a message');
      w.posted.push(m);
    },
    terminate: () => {
      w.terminated = true;
    },
    says: (data: unknown) => {
      for (const l of [...on.message!]) l({ data });
    },
    fails: (type: 'error' | 'messageerror') => {
      for (const l of [...on[type]!]) l({ data: undefined, message: 'the thread stopped' });
    },
    answers: (i = w.posted.length - 1, value = 'answered') => {
      const m = w.posted[i]!;
      w.says({ id: m.id, ok: true, ask: m.ask, value });
    }
  };
  return w;
};
const settle = () => vi.advanceTimersByTimeAsync(0);
const MINUTE = 60_000;

/** A client over workers this test starts, and every worker it started. */
const aClient = () => {
  const started: FakeWorker[] = [];
  const client = vaultBuilderOnWorkers(() => {
    const w = aWorker();
    started.push(w);
    return w;
  }, NET);
  return { client, started };
};
/** Asks, and lets the first (or next) worker say it is ready. */
const asked = async (c: ReturnType<typeof aClient>, ready = true) => {
  const outcome: { value?: unknown; error?: unknown; done: boolean } = { done: false };
  const promise = c.client.companyWide().then(
    (v) => {
      outcome.value = v;
      outcome.done = true;
    },
    (e) => {
      outcome.error = e;
      outcome.done = true;
    }
  );
  await settle();
  const w = c.started[c.started.length - 1]!;
  if (ready && w.posted.length === 0) {
    w.says({ kind: 'vault-worker-ready' });
    await settle();
  }
  return { outcome, promise, worker: w };
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('EVERY ASK OF THE VAULT WORKER ANSWERS OR FAILS WITH A REASON', () => {
  it('a worker that says nothing for ten minutes fails every waiting ask, and is stopped', async () => {
    /* RED WHEN: an ask has no time limit - a worker that went quiet leaves the page waiting for ever. */
    const c = aClient();
    const one = await asked(c);
    const two = await asked(c);
    expect(one.worker.posted).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(PROOF_CEILING_MS - 1);
    expect(one.outcome.done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    for (const a of [one, two]) {
      expect(a.outcome.error).toBeInstanceOf(VaultAskFailed);
      expect(askFailure(a.outcome.error).reason).toBe('took-too-long');
      expect(askFailure(a.outcome.error).ask).toBe('company-wide');
    }
    expect(one.worker.terminated).toBe(true);
  });

  it('a proof that starts nine minutes in has its own ten minutes', async () => {
    /* RED WHEN: the worker's word about a running proof does not restart the time limit - a long proof is stopped half way. */
    const c = aClient();
    const a = await asked(c);
    const id = a.worker.posted[0]!.id;
    await vi.advanceTimersByTimeAsync(9 * MINUTE);
    a.worker.says({ kind: 'vault-proof', id, ask: 'company-wide', circuit: 'payout', state: 'started' });
    await vi.advanceTimersByTimeAsync(9 * MINUTE);
    expect(a.outcome.done).toBe(false);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(askFailure(a.outcome.error).reason).toBe('took-too-long');
  });

  it('two proofs in one ask, fifteen minutes in all, are answered', async () => {
    /* RED WHEN: one ask has one time limit - a company's deploy and its second step, proved in turn, never finish. */
    const c = aClient();
    const a = await asked(c);
    const id = a.worker.posted[0]!.id;
    const word = (state: string) =>
      a.worker.says({ kind: 'vault-proof', id, ask: 'company-wide', circuit: null, state });
    word('started');
    await vi.advanceTimersByTimeAsync(8 * MINUTE);
    word('ended');
    word('started');
    await vi.advanceTimersByTimeAsync(7 * MINUTE);
    word('ended');
    a.worker.answers(0, 'both proved');
    await settle();
    expect(a.outcome.value).toBe('both proved');
  });

  it("an ask waiting behind another ask's proof is not failed while that proof runs", async () => {
    /* RED WHEN: each ask is timed only by words about itself - a read waiting behind a long proof stops the worker and the proof with it. */
    const c = aClient();
    const reading = await asked(c);
    const proving = await asked(c);
    await vi.advanceTimersByTimeAsync(9 * MINUTE);
    proving.worker.says({
      kind: 'vault-proof',
      id: proving.worker.posted[1]!.id,
      ask: 'company-wide',
      circuit: 'payout',
      state: 'started'
    });
    await vi.advanceTimersByTimeAsync(3 * MINUTE);
    expect(reading.outcome.done).toBe(false);
    expect(reading.worker.terminated).toBe(false);
  });

  it('an ask that is never answered fails at the time limit while other asks keep being answered', async () => {
    /* RED WHEN: an answer to another ask restarts every window - a deposit whose build never finishes waits for as long as the page keeps reading. */
    const c = aClient();
    const stuck = await asked(c);
    for (let minute = 1; minute < 10; minute += 1) {
      await vi.advanceTimersByTimeAsync(MINUTE);
      const read = await asked(c);
      read.worker.answers(read.worker.posted.length - 1);
      await settle();
      expect(read.outcome.value).toBe('answered');
    }
    expect(stuck.outcome.done).toBe(false);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(askFailure(stuck.outcome.error).reason).toBe('took-too-long');
  });

  it('the time limit is checked once when it is due, not over and over after each word', async () => {
    /* RED WHEN: the time limit is scheduled from an ask's posting alone, or a word leaves the timer before it running - the page runs timers with no delay, or one more for every word. */
    const c = aClient();
    const a = await asked(c);
    await vi.advanceTimersByTimeAsync(9 * MINUTE);
    a.worker.says({ kind: 'vault-worker-busy' });
    const timers = vi.spyOn(globalThis, 'setTimeout');
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(timers.mock.calls.length).toBeLessThanOrEqual(2);
    timers.mockRestore();
    for (let word = 0; word < 10; word += 1) {
      a.worker.says({ kind: 'vault-worker-busy' });
      await vi.advanceTimersByTimeAsync(MINUTE);
    }
    expect(vi.getTimerCount()).toBeLessThanOrEqual(2);
    expect(a.outcome.done).toBe(false);
  });

  it('an ask posted after the worker was quiet for longer than the limit has its own ten minutes', async () => {
    /* RED WHEN: an ask's window is taken from the worker's last word alone - a deposit started on a page left open fails at once. */
    const c = aClient();
    const first = await asked(c);
    first.worker.answers(0);
    await settle();
    await vi.advanceTimersByTimeAsync(11 * MINUTE);
    const later = await asked(c);
    await vi.advanceTimersByTimeAsync(9 * MINUTE);
    expect(later.outcome.done).toBe(false);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(askFailure(later.outcome.error).reason).toBe('took-too-long');
  });

  it('an answer to a different kind of ask is refused, never handed over as this one', async () => {
    /* RED WHEN: an answer is matched by its number alone - a caller is handed another ask's result as its own. */
    const c = aClient();
    const a = await asked(c);
    a.worker.says({ id: a.worker.posted[0]!.id, ok: true, ask: 'born-held-vault', vault: 'v', tx: 't', landsBy: 0 });
    await settle();
    expect(errorOf(a.outcome.error).message).toBe('the vault worker answered a different question.');
  });

  it('a worker that stops after it started fails every waiting ask, and so does an answer the page cannot read', async () => {
    /* RED WHEN: the worker's error after it started is not heard - an ask waits for ever on a worker that is gone. */
    for (const [type, reason] of [
      ['error', 'stopped'],
      ['messageerror', 'unreadable-answer']
    ] as const) {
      const c = aClient();
      const one = await asked(c);
      const two = await asked(c);
      one.worker.fails(type);
      await settle();
      expect(askFailure(one.outcome.error).reason).toBe(reason);
      expect(askFailure(two.outcome.error).reason).toBe(reason);
      expect(one.worker.terminated).toBe(true);
    }
  });

  it('the next ask after a failure starts a new worker and is answered', async () => {
    /* RED WHEN: a stopped worker is kept - every ask after the first failure fails too, until the page is reloaded. */
    const c = aClient();
    const first = await asked(c);
    first.worker.fails('error');
    await settle();
    const next = await asked(c);
    expect(c.started).toHaveLength(2);
    expect(next.worker).not.toBe(first.worker);
    next.worker.answers();
    await settle();
    expect(next.outcome.value).toBe('answered');
  });

  it('a new worker that never says it is ready fails the ask that started it after thirty seconds', async () => {
    /* RED WHEN: a replacement worker that never starts is waited for without a limit. */
    const c = aClient();
    const first = await asked(c);
    first.worker.fails('error');
    await settle();
    const next = await asked(c, false);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(askFailure(next.outcome.error).reason).toBe('did-not-start');
    expect(next.worker.terminated).toBe(true);
  });

  it("the worker's word about a proof is never taken for the answer", async () => {
    /* RED WHEN: any message carrying an ask's id is taken for its answer - the page reads a proof's start as a failed ask. */
    const c = aClient();
    const a = await asked(c);
    a.worker.says({
      kind: 'vault-proof',
      id: a.worker.posted[0]!.id,
      ask: 'company-wide',
      circuit: 'payout',
      state: 'started'
    });
    await settle();
    expect(a.outcome.done).toBe(false);
    a.worker.answers(0, 'the answer');
    await settle();
    expect(a.outcome.value).toBe('the answer');
  });

  it('a refusal the worker answered with keeps its words and its name', async () => {
    /* RED WHEN: the worker's error reaches the page as a bare message - an approval already made then reads as a failure. */
    const c = aClient();
    const a = await asked(c);
    a.worker.says({
      id: a.worker.posted[0]!.id,
      ok: false,
      error: 'you have already approved this proposal',
      name: 'CallNotBuilt'
    });
    await settle();
    const e = askFailure(a.outcome.error);
    expect(e).toBeInstanceOf(VaultAskFailed);
    expect([e.reason, e.name, e.workerName, e.message]).toEqual([
      'answered',
      'CallNotBuilt',
      'CallNotBuilt',
      'you have already approved this proposal'
    ]);
  });

  it('what a stopped worker still says is not heard', async () => {
    /* RED WHEN: a stopped worker's late answer is matched to a new ask by its number. */
    const c = aClient();
    const first = await asked(c);
    first.worker.fails('error');
    await settle();
    const next = await asked(c);
    first.worker.says({
      id: next.worker.posted[0]!.id,
      ok: true,
      ask: 'company-wide',
      value: 'from the stopped worker'
    });
    await settle();
    expect(next.outcome.done).toBe(false);
  });

  it('a client over a worker that is already running listens to its messages only, and still has the time limit', async () => {
    /* RED WHEN: the client over a running worker listens for its errors too - a test worker that ignores the event name reads every answer as a stop. */
    const listeners: Listener[] = [];
    const posted: Message[] = [];
    const client = vaultBuilderOver(
      {
        addEventListener: (_t: 'message', l: Listener) => {
          listeners.push(l);
        },
        postMessage: (m: unknown) => {
          if (isMessage(m)) posted.push(m);
        }
      },
      NET
    );
    const answered = client.companyWide();
    await settle();
    expect(listeners).toHaveLength(1);
    listeners.forEach((l) => l({ data: { id: posted[0]!.id, ok: true, ask: 'company-wide', value: 'v' } }));
    await expect(answered).resolves.toBe('v');
    const silent = client.companyWide().catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(PROOF_CEILING_MS);
    expect(askFailure(await silent).reason).toBe('took-too-long');
  });
});

describe('THE WORKER TELLS THE PAGE WHAT IT IS DOING', () => {
  it('a word is said as each proof starts and as it ends', async () => {
    /* RED WHEN: a proof is not told to the page - the page's time limit stops a proof that is still working. */
    const said: unknown[] = [];
    let finish: (v: { serialize(): Uint8Array }) => void = () => undefined;
    const deps = async () =>
      workerDepsWith({
        prove: () =>
          new Promise<{ serialize(): Uint8Array }>((r) => {
            finish = r;
          })
      });
    const d = await provingToldOf(deps, (m) => said.push(m))();
    const proof = d.prove(anUnprovenTx(), 'payout');
    expect(said).toEqual([{ kind: 'vault-proof' }]);
    finish({ serialize: () => new Uint8Array() });
    await proof;
    expect(said).toEqual([{ kind: 'vault-proof' }, { kind: 'vault-proof' }]);
  });

  it('an answer the worker cannot send goes back as a failure', async () => {
    /* RED WHEN: an answer that cannot be copied to the page is dropped - the ask is never answered. */
    const posted: Message[] = [];
    let onMessage: AskListener = () => undefined;
    let throwOnce = true;
    const scope = {
      addEventListener: (_t: string, l: AskListener) => {
        onMessage = l;
      },
      postMessage: (m: unknown) => {
        if (!isMessage(m)) throw new Error('the worker posted something that is not a message');
        if (m.ok === true && throwOnce) {
          throwOnce = false;
          const e = new Error('could not be cloned');
          e.name = 'DataCloneError';
          throw e;
        }
        posted.push(m);
      }
    };
    startVaultWorker(scope, async () =>
      workerDepsWith({ accountPure: { ...accountModule.pureCircuits, companyWide: () => new Uint8Array([1]) } })
    );
    onMessage({ data: { id: 1, ask: 'company-wide', network: NET } });
    await vi.waitFor(() => expect(posted.some((m) => m.id === 1)).toBe(true));
    expect(posted.find((m) => m.id === 1)).toMatchObject({ id: 1, ok: false, name: 'DataCloneError' });
  });

  it('a refusal crosses with its reason apart from the sentence it ended on, so the page ends on its own', async () => {
    const posted: Record<string, unknown>[] = [];
    let onMessage: (event: { readonly data: VaultAsk }) => void = () => undefined;
    startVaultWorker(
      {
        addEventListener: (_t: 'message', l: typeof onMessage) => {
          onMessage = l;
        },
        postMessage: (m: unknown) => {
          if (isMessage(m)) posted.push(m);
        }
      },
      async () => {
        throw new RefusedBecause('the pay keys do not open it.', 'Nothing was proved or sent.');
      }
    );
    onMessage({ data: { id: 1, ask: 'company-wide', network: NET } });
    await vi.waitFor(() => expect(posted.some((m) => m.id === 1)).toBe(true));
    /* RED WHEN: the reason is lost on the way, and what the page says about a refused charge ends twice. */
    expect(posted.find((m) => m.id === 1)).toMatchObject({
      error: 'the pay keys do not open it. Nothing was proved or sent',
      because: 'the pay keys do not open it'
    });
  });

  it('how a proof server failed crosses whole, and no other error is taken for one', async () => {
    const failing = (thrown: Error) => {
      const toPage: Listener[] = [];
      let toWorker: AskListener = () => undefined;
      startVaultWorker(
        {
          addEventListener: (_t: 'message', l: AskListener) => {
            toWorker = l;
          },
          postMessage: (data: unknown) => toPage.forEach((l) => l({ data }))
        },
        () => Promise.reject(thrown)
      );
      const running = {
        addEventListener: (_t: 'message', l: Listener) => void toPage.push(l),
        postMessage: (m: unknown) => {
          if (isAsk(m)) toWorker({ data: m });
        }
      };
      return vaultBuilderOver(running, NET)
        .companyWide()
        .then(
          () => 'answered',
          (e: unknown) => proofServerFailureOf(e)
        );
    };
    /* RED WHEN: a payment a server may hold is told as an error of this device's, and the person is never asked what to do. */
    expect(await failing(new ProofServerFailed('no-proof'))).toBe('no-proof');
    expect(await failing(new ProofServerFailed('not-sent'))).toBe('not-sent');
    expect(await failing(Object.assign(new Error('other'), { kind: 'no-proof' }))).toBeNull();
  });
});

/* The page's client over the worker's own ask handling: what one side posts the other hears a turn later, and the
 * worker's code loads on its first ask. The fake clock rules; loading takes LOAD_MS. */
describe('A READ IS TIMED FROM WHEN THE WORKER STARTS IT, NOT FROM WHEN THE WORKER STARTS LOADING', () => {
  const LOAD_MS = 25_000;
  const indexer = { indexerUri: 'https://i.example/graphql', indexerWsUri: 'wss://i.example/ws' };
  const later = <T>(ms: number, value: T) =>
    new Promise<T>((resolve) => {
      setTimeout(() => resolve(value), ms);
    });
  const chainWhoseEventsAre = (eventsOf: NoteEvents['eventsOf']): VaultChainSource => ({
    contractState: async () => null,
    deployState: async () => null,
    transactions: { of: async () => [] },
    events: { eventsOf },
    atOneBlock: async () => null
  });
  const overTheWorker = (made: Partial<WorkerDeps>) => {
    let loading: Promise<WorkerDeps> | null = null;
    const deps = () => (loading ??= later(LOAD_MS, workerDepsWith(made)));
    return vaultBuilderOnWorkers(() => {
      const page = aWorker();
      const inside: AskListener[] = [];
      const scope = {
        addEventListener: (_t: string, l: AskListener) => {
          inside.push(l);
        },
        postMessage: (m: unknown) => {
          queueMicrotask(() => page.says(m));
        }
      };
      page.postMessage = (m: unknown) => {
        queueMicrotask(() => {
          if (isAsk(m)) for (const l of inside) l({ data: m });
        });
      };
      queueMicrotask(() => startVaultWorker(scope, deps));
      return page;
    }, NET);
  };
  const outcomeOf = <T>(p: Promise<T>) => {
    const o: { done: boolean; value?: T; error?: unknown } = { done: false };
    p.then(
      (v) => {
        o.done = true;
        o.value = v;
      },
      (e: unknown) => {
        o.done = true;
        o.error = e;
      }
    );
    return o;
  };
  /* What the worker loads for an ask, loaded once here so the fake clock alone decides when the ask goes on. */
  beforeEach(async () => {
    vi.useRealTimers();
    await import('./vault-on-chain-here.js');
    vi.useFakeTimers();
  });

  it("a read the worker answers in three seconds is answered, though the worker took longer than the read's twenty seconds to load", async () => {
    /* RED WHEN: the read's twenty seconds start when it is posted - the worker's loading uses them up and an account
     * that is on the chain cannot be opened after a refresh. */
    const client = overTheWorker({ chainSourceAt: () => chainWhoseEventsAre(() => later(3_000, [])) });
    const read = outcomeOf(client.eventsOf({ transactionHash: 'cc', indexer }));
    await vi.advanceTimersByTimeAsync(LOAD_MS + 2_999);
    expect(read.done).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(read.error).toBeUndefined();
    expect(read).toEqual({ done: true, value: [] });
  });

  it('a read that itself takes longer than twenty seconds still ends at twenty seconds, with the same words', async () => {
    /* RED WHEN: a read the worker has started is no longer held to twenty seconds, or ends without saying what did not answer. */
    const client = overTheWorker({
      chainSourceAt: () => chainWhoseEventsAre(() => new Promise(() => undefined))
    });
    const read = outcomeOf(client.eventsOf({ transactionHash: 'cc', indexer }));
    await vi.advanceTimersByTimeAsync(LOAD_MS + SERVICE_READ_BOUND_MS - 1);
    expect(read.done).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(read.done).toBe(true);
    expect(errorOf(read.error).message).toMatch(/^The network \(events-of\) did not answer within 20 seconds/);
  });
});

describe("A SPENDING POLICY'S KEYS, ASKED FOR ONE PAIR OR FOR EVERY PAIR AT ONCE", () => {
  const PAIR = { vault: 'ab'.repeat(32), asset: 'cd'.repeat(32), assetBlinding: 'ef'.repeat(32) };
  const KEYS = { assetKey: '01', policyKey: '02', onKey: '03', barKey: '04', commitment: null };
  const answering = async (c: ReturnType<typeof aClient>, keys: unknown) => {
    await settle();
    const w = c.started[c.started.length - 1]!;
    if (w.posted.length === 0) {
      w.says({ kind: 'vault-worker-ready' });
      await settle();
    }
    const m = w.posted[w.posted.length - 1]!;
    w.says({ id: m.id, ok: true, ask: m.ask, keys });
    return m;
  };

  it('every pair goes in one message and each is answered on its own, a refused pair refused alone', async () => {
    const c = aClient();
    const each = c.client.spendingPolicyKeysOfEach([PAIR, { ...PAIR, vault: 'zz' }]);
    const posted = await answering(c, [{ keys: KEYS }, { refused: 'not a vault' }]);
    /* RED WHEN: the pairs are sent to the worker in more than one message, or one pair's refusal refuses another. */
    expect(posted).toMatchObject({ ask: 'spending-policy-keys', pairs: [PAIR, { ...PAIR, vault: 'zz' }] });
    const read = await each;
    expect(read[0]).toEqual({ status: 'fulfilled', value: KEYS });
    expect(read[1]).toMatchObject({ status: 'rejected', reason: { message: 'not a vault' } });
    /* RED WHEN: an answer that leaves out a pair is taken, so a pair would be shown another's keys or none. */
    const short = c.client.spendingPolicyKeysOfEach([PAIR, PAIR]);
    await answering(c, [{ keys: KEYS }]);
    await expect(short).rejects.toThrow(/every vault and currency asked/u);
  });

  it('one pair asked alone gives its keys, or throws why they could not be made', async () => {
    const c = aClient();
    const one = c.client.spendingPolicyKeys(PAIR);
    const posted = await answering(c, [{ keys: KEYS }]);
    expect(posted).toMatchObject({ ask: 'spending-policy-keys', pairs: [PAIR] });
    expect(await one).toEqual(KEYS);
    /* RED WHEN: a pair whose keys the worker refused is given back as keys. */
    const refused = c.client.spendingPolicyKeys(PAIR);
    const thrown = expect(refused).rejects.toThrow('not a vault');
    await answering(c, [{ refused: 'not a vault' }]);
    await thrown;
  });
});
