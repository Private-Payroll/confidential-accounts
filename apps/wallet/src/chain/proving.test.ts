import * as L from '@midnightntwrk/ledger-v9';
import { LedgerTransaction } from '@midnightntwrk/midnight-js-types';
import { DefaultForkSchedule } from '@midnightntwrk/wallet-sdk';
import { Transaction as EarlierTransaction } from '@midnightntwrk/wallet-sdk/ledger/v8';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  browserProvingProvider,
  buffersOf,
  builderProving,
  KEPT_IDLE_MS,
  keptProvers,
  makeBrowserProvingService,
  type ProofEvent,
  type ProvingWorkerLike
} from './proving.js';

/* A worker that has proved is kept for the next proof of its circuit; proofs that run together each get their own, and a
   worker that failed is never used again. */

/** What a proving worker's two listeners take, as `ProvingWorkerLike` declares them. */
type Listeners = ProvingWorkerLike['addEventListener'] extends {
  (type: 'message', listener: infer M): void;
  (type: 'error', listener: infer E): void;
}
  ? { message: M; error: E }
  : never;

const opOf = (m: unknown): unknown => (typeof m === 'object' && m !== null && 'op' in m ? m.op : undefined);

/** A worker the test answers for, recording what it was sent. */
class AWorker implements ProvingWorkerLike {
  static made: AWorker[] = [];
  readonly sent: unknown[] = [];
  readonly moved: (Transferable[] | undefined)[] = [];
  terminated = false;
  private onMessage: Listeners['message'][] = [];
  private onError: Listeners['error'][] = [];
  constructor() {
    AWorker.made.push(this);
  }
  postMessage(m: unknown, transfer?: Transferable[]): void {
    this.sent.push(m);
    this.moved.push(transfer);
  }
  addEventListener(type: 'message', listener: Listeners['message']): void;
  addEventListener(type: 'error', listener: Listeners['error']): void;
  addEventListener(type: 'message' | 'error', listener: Listeners['message'] & Listeners['error']): void {
    if (type === 'message') this.onMessage.push(listener);
    else this.onError.push(listener);
  }
  terminate(): void {
    this.terminated = true;
  }
  says(data: Parameters<Listeners['message']>[0]['data']): void {
    for (const l of this.onMessage) l({ data });
  }
  breaks(message: string): void {
    for (const l of this.onError) l({ message });
  }
  /** The work orders this worker was sent, without the key-material answers. */
  get orders(): unknown[] {
    return this.sent.filter((m) => opOf(m) !== 'answer');
  }
}

const km = (name: string) => ({
  lookupKey: vi.fn(async (loc: string) => ({
    proverKey: new Uint8Array([1]),
    verifierKey: new Uint8Array([2]),
    ir: new Uint8Array([3]),
    from: name,
    loc
  })),
  getParams: vi.fn(async (k: number) => new Uint8Array([k]))
});
/** The first two workers started. */
const twoMade = (): [AWorker, AWorker] => {
  const [first, second] = AWorker.made;
  if (first === undefined || second === undefined) throw new Error('two workers were not started');
  return [first, second];
};
const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
};
const SPEND = 'midnight/zswap/spend';
const OUTPUT = 'midnight/zswap/output';

afterEach(() => {
  AWorker.made = [];
  vi.useRealTimers();
});

describe("THE WALLET'S PROVERS, KEPT BETWEEN PROOFS", () => {
  it('proofs asked together each get a worker, and each answer goes back to the proof that asked', async () => {
    const provers = keptProvers(() => new AWorker());
    const spend = provers.run('prove', SPEND, new Uint8Array([1]), km('a'));
    const output = provers.run('prove', OUTPUT, new Uint8Array([2]), km('a'));
    /* RED WHEN: proofs asked together are made to wait for one another on one worker. */
    expect(AWorker.made).toHaveLength(2);
    const [w1, w2] = twoMade();
    w1.says({ op: 'ready' });
    w2.says({ op: 'ready' });
    /* RED WHEN: a worker is not told which key the proof is for, so it cannot choose the prover that key needs. */
    expect(w1.orders).toEqual([
      { op: 'prove', keyLocation: SPEND, preimage: new Uint8Array([1]), overwriteBindingInput: undefined }
    ]);
    /* The second finishes first. */
    w2.says({ op: 'result', value: 'output proof' });
    w1.says({ op: 'result', value: 'spend proof' });
    /* RED WHEN: answers cross, and a proof lands in the wrong place in the transaction - a faster proof that is not the same transaction. */
    expect(await spend).toBe('spend proof');
    expect(await output).toBe('output proof');
  });

  it('the next proof of the same circuit reuses the worker that has its key, and posts at once', async () => {
    const provers = keptProvers(() => new AWorker());
    const first = provers.run('prove', SPEND, new Uint8Array([1]), km('a'));
    const w = AWorker.made[0]!;
    w.says({ op: 'ready' });
    w.says({ op: 'result', value: 'one' });
    await first;
    expect(provers.idle).toBe(1);
    const second = provers.run('prove', SPEND, new Uint8Array([9]), km('b'));
    /* RED WHEN: every proof starts a new worker and reads its key again - the 6 to 14 seconds this keeps. */
    expect(AWorker.made).toHaveLength(1);
    expect(w.orders).toHaveLength(2);
    w.says({ op: 'result', value: 'two' });
    expect(await second).toBe('two');
    /* A proof of another circuit is not handed a worker that holds the wrong key. */
    const other = provers.run('prove', OUTPUT, new Uint8Array([3]), km('a'));
    expect(AWorker.made).toHaveLength(2);
    AWorker.made[1]!.says({ op: 'ready' });
    AWorker.made[1]!.says({ op: 'result', value: 'three' });
    expect(await other).toBe('three');
  });

  it('asks the key material of the proof it is working on, and of no other', async () => {
    const provers = keptProvers(() => new AWorker());
    const a = km('a');
    const b = km('b');
    const first = provers.run('prove', SPEND, new Uint8Array([1]), a);
    const w = AWorker.made[0]!;
    w.says({ op: 'ready' });
    w.says({ op: 'getParams', askId: 0, k: 14 });
    await settle();
    expect(a.getParams).toHaveBeenCalledWith(14);
    w.says({ op: 'result', value: 'one' });
    await first;
    const second = provers.run('prove', SPEND, new Uint8Array([2]), b);
    w.says({ op: 'getParams', askId: 7, k: 15 });
    await settle();
    /* RED WHEN: a kept worker keeps answering from the material of the proof it was first made for. */
    expect(b.getParams).toHaveBeenCalledWith(15);
    expect(a.getParams).toHaveBeenCalledTimes(1);
    expect(w.sent.at(-1)).toEqual({ op: 'answer', askId: 7, ok: true, value: new Uint8Array([15]) });
    w.says({ op: 'result', value: 'two' });
    await second;
  });

  it('a worker whose proof failed, or that broke, is never given another proof', async () => {
    const provers = keptProvers(() => new AWorker());
    const failed = provers.run('prove', SPEND, new Uint8Array([1]), km('a'));
    AWorker.made[0]!.says({ op: 'ready' });
    AWorker.made[0]!.says({ op: 'failure', error: 'the circuit did not hold' });
    await expect(failed).rejects.toThrow('the circuit did not hold');
    /* RED WHEN: a worker left in an unknown state by a failed proof is kept. */
    expect(AWorker.made[0]!.terminated).toBe(true);
    expect(provers.idle).toBe(0);
    const broken = provers.run('prove', SPEND, new Uint8Array([2]), km('a'));
    AWorker.made[1]!.breaks('out of memory');
    await expect(broken).rejects.toThrow('out of memory');
    /* RED WHEN: a worker that broke is left running beside the next one. */
    expect(AWorker.made[1]!.terminated).toBe(true);
    const next = provers.run('prove', SPEND, new Uint8Array([3]), km('a'));
    expect(AWorker.made).toHaveLength(3);
    AWorker.made[2]!.says({ op: 'ready' });
    AWorker.made[2]!.says({ op: 'result', value: 'fine' });
    expect(await next).toBe('fine');
  });

  it('keeps one idle worker per circuit, lets it go after the idle time, and lets them all go on stop', async () => {
    vi.useFakeTimers();
    const provers = keptProvers(() => new AWorker());
    const a = provers.run('prove', SPEND, new Uint8Array([1]), km('a'));
    const b = provers.run('prove', SPEND, new Uint8Array([2]), km('a'));
    for (const w of AWorker.made) {
      w.says({ op: 'ready' });
      w.says({ op: 'result', value: 'x' });
    }
    await a;
    await b;
    /* RED WHEN: every finished worker is kept, holding the memory it proved in. */
    expect(provers.idle).toBe(1);
    expect(AWorker.made.filter((w) => w.terminated)).toHaveLength(1);
    vi.advanceTimersByTime(KEPT_IDLE_MS + 1);
    /* RED WHEN: an idle worker is kept for as long as the page is open. */
    expect(provers.idle).toBe(0);
    expect(AWorker.made.every((w) => w.terminated)).toBe(true);
    const c = provers.run('prove', OUTPUT, new Uint8Array([3]), km('a'));
    AWorker.made[2]!.says({ op: 'ready' });
    AWorker.made[2]!.says({ op: 'result', value: 'y' });
    await c;
    provers.stop();
    expect(AWorker.made[2]!.terminated).toBe(true);
  });

  it('a proof that has not finished after ten minutes is refused, its worker is ended, nothing is kept, and the next proof gets a new worker', async () => {
    // RED WHEN: a proof that never answers is waited on for ever, its worker is left running, or the stuck worker is kept for the next proof
    vi.useFakeTimers();
    const provers = keptProvers(() => new AWorker());
    const proof = provers.run('prove', SPEND, new Uint8Array([1]), km('a'));
    let over = false;
    const outcome = proof
      .then(
        () => 'answered',
        (e: unknown) => e
      )
      .finally(() => {
        over = true;
      });
    const stuck = AWorker.made[0]!;
    stuck.says({ op: 'ready' });

    await vi.advanceTimersByTimeAsync(599_999);
    expect(over).toBe(false);
    expect(stuck.terminated).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const refusal = await outcome;

    expect(refusal).toMatchObject({ message: expect.stringMatching(/did not finish within ten minutes/u) });
    expect(stuck.terminated).toBe(true);
    expect(provers.idle).toBe(0);
    stuck.says({ op: 'result', value: 'too late' });
    expect(provers.idle).toBe(0);
    const next = provers.run('prove', SPEND, new Uint8Array([2]), km('a'));
    expect(AWorker.made).toHaveLength(2);
    const fresh = AWorker.made[1]!;
    expect(fresh.terminated).toBe(false);
    fresh.says({ op: 'ready' });
    fresh.says({ op: 'result', value: 'fine' });
    expect(await next).toBe('fine');
  });

  it('a proof that finishes one tick before the ten minutes is answered and its worker is kept', async () => {
    // RED WHEN: a proof is refused before the full ten minutes are over, or a proof that finished in time ends its worker
    vi.useFakeTimers();
    const provers = keptProvers(() => new AWorker());
    const proof = provers.run('prove', SPEND, new Uint8Array([1]), km('a'));
    const w = AWorker.made[0]!;
    w.says({ op: 'ready' });
    await vi.advanceTimersByTimeAsync(599_999);
    w.says({ op: 'result', value: 'in time' });

    expect(await proof).toBe('in time');
    expect(w.terminated).toBe(false);
    expect(provers.idle).toBe(1);
  });

  it('hands the circuit the ledger names to the prover, for a proof and for a check, and asks the key of that same circuit', async () => {
    // RED WHEN: a proof or a check is run under another circuit than the one the ledger asked for, or the key lookup ignores the circuit
    const run = vi.fn(async (op: string, ..._rest: unknown[]) => (op === 'check' ? [] : new Uint8Array([1])));
    const recording = { run, stop: () => undefined, idle: 0 };
    const keys = km('a');
    const provider = browserProvingProvider(keys, { provers: recording });
    await provider!.prove(new Uint8Array([5]), OUTPUT, 3n);
    await provider!.check(new Uint8Array([6]), SPEND);
    await provider!.prove(new Uint8Array([7]), SPEND);

    expect(run.mock.calls).toEqual([
      ['prove', OUTPUT, new Uint8Array([5]), keys, 3n],
      ['check', SPEND, new Uint8Array([6]), keys, undefined],
      ['prove', SPEND, new Uint8Array([7]), keys, undefined]
    ]);
    await provider!.lookupKey(OUTPUT);
    await provider!.lookupKey(SPEND);
    expect(keys.lookupKey.mock.calls).toEqual([[OUTPUT], [SPEND]]);
  });

  it('the proving service refuses anything that is not a ledger-v9 transaction, and proves nothing', async () => {
    // RED WHEN: something that is not a ledger-v9 transaction is proved, or reaches the workers at all
    const run = vi.fn(async (op: string, ..._rest: unknown[]) => (op === 'check' ? [] : new Uint8Array([1])));
    const recording = { run, stop: () => undefined, idle: 0 };
    const service = makeBrowserProvingService(km('a'), { provers: recording });
    const earlier = EarlierTransaction.fromParts('undeployed');
    await expect(service.prove(earlier, DefaultForkSchedule.v9)).rejects.toThrow(/earlier ledger/u);
    expect(run).not.toHaveBeenCalled();
  });

  it('the proving service says each proof starting and ending, and a failed check ends too', async () => {
    // RED WHEN: a proof or a check that starts is never reported as ended, or a failure is not passed on
    const provers = keptProvers(() => new AWorker());
    const events: ProofEvent[] = [];
    const provider = browserProvingProvider(km('a'), { provers, onProof: (e) => events.push(e) });
    const proof = provider!.prove(new Uint8Array([5]), OUTPUT, 3n);

    expect(events).toEqual([{ op: 'prove', at: 'start' }]);
    AWorker.made[0]!.says({ op: 'ready' });
    expect(AWorker.made[0]!.orders).toEqual([
      { op: 'prove', keyLocation: OUTPUT, preimage: new Uint8Array([5]), overwriteBindingInput: 3n }
    ]);
    AWorker.made[0]!.says({ op: 'result', value: new Uint8Array([6]) });
    await proof;
    expect(events).toEqual([
      { op: 'prove', at: 'start' },
      { op: 'prove', at: 'end' }
    ]);
    const failing = provider!.check(new Uint8Array([7]), OUTPUT);
    AWorker.made[0]!.says({ op: 'failure', error: 'no' });
    await expect(failing).rejects.toThrow('no');

    expect(events.slice(2)).toEqual([
      { op: 'check', at: 'start' },
      { op: 'check', at: 'end' }
    ]);
  });

  it('stopping ends every kept worker and clears the idle timers, and a proof still running when it stops keeps nothing', async () => {
    // RED WHEN: stopping leaves a kept worker running, a let-go timer pending, or lets a proof that finishes afterwards keep its worker
    vi.useFakeTimers();
    const provers = keptProvers(() => new AWorker());
    const done = provers.run('prove', SPEND, new Uint8Array([1]), km('a'));
    const running = provers.run('prove', OUTPUT, new Uint8Array([2]), km('a'));
    const [kept, busy] = twoMade();
    kept.says({ op: 'ready' });
    kept.says({ op: 'result', value: 'x' });
    busy.says({ op: 'ready' });
    await done;
    expect(provers.idle).toBe(1);

    provers.stop();

    expect(kept.terminated).toBe(true);
    expect(provers.idle).toBe(0);
    expect(vi.getTimerCount()).toBe(1);
    busy.says({ op: 'result', value: 'y' });
    expect(await running).toBe('y');
    expect(busy.terminated).toBe(true);
    expect(provers.idle).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a finished or failed proof leaves no ten-minute timer behind', async () => {
    // RED WHEN: every proof that ends leaves its ten-minute timer pending
    vi.useFakeTimers();
    const provers = keptProvers(() => new AWorker());
    const ok = provers.run('prove', SPEND, new Uint8Array([1]), km('a'));
    expect(vi.getTimerCount()).toBe(1);
    AWorker.made[0]!.says({ op: 'ready' });
    AWorker.made[0]!.says({ op: 'result', value: 'x' });
    await ok;
    expect(vi.getTimerCount()).toBe(1);
    provers.stop();
    expect(vi.getTimerCount()).toBe(0);

    const bad = provers.run('prove', OUTPUT, new Uint8Array([2]), km('a'));
    AWorker.made[1]!.says({ op: 'ready' });
    AWorker.made[1]!.says({ op: 'failure', error: 'no' });
    await expect(bad).rejects.toThrow('no');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a kept worker that dies while idle is never given another proof', async () => {
    // RED WHEN: a proof is handed to a worker that has already died
    const provers = keptProvers(() => new AWorker());
    const first = provers.run('prove', SPEND, new Uint8Array([1]), km('a'));
    const old = AWorker.made[0]!;
    old.says({ op: 'ready' });
    old.says({ op: 'result', value: 'one' });
    await first;
    expect(provers.idle).toBe(1);
    old.breaks('out of memory');

    const second = provers.run('prove', SPEND, new Uint8Array([2]), km('a'));
    expect(AWorker.made).toHaveLength(2);
    expect(old.terminated).toBe(true);
    AWorker.made[1]!.says({ op: 'ready' });
    AWorker.made[1]!.says({ op: 'result', value: 'two' });
    expect(await second).toBe('two');
    provers.stop();
  });

  for (const kind of ['lookupKey', 'getParams'] as const) {
    it(`two workers asking for ${kind} under the same ask number each get their own answer, in any order`, async () => {
      // RED WHEN: an answer reaches the newest worker or the wrong proof's key material instead of the worker that asked
      const materialOf = (b: Uint8Array) => ({ proverKey: b, verifierKey: b, ir: b });
      const answered = (b: Uint8Array) => (kind === 'lookupKey' ? materialOf(b) : b);
      const [one, two, three] = [new Uint8Array([1]), new Uint8Array([2]), new Uint8Array([3])] as const;
      const slow = (name: string) => {
        const asked: unknown[] = [];
        const gates: { ok: (v: Uint8Array) => void; no: (e: Error) => void }[] = [];
        const ask = (what: unknown) =>
          new Promise<Uint8Array>((ok, no) => {
            asked.push(what);
            gates.push({ ok, no });
          });
        return {
          name,
          asked,
          gates,
          lookupKey: vi.fn((loc: string) => ask(loc).then(materialOf)),
          getParams: vi.fn((k: number) => ask(k))
        };
      };
      const older = slow('older');
      const newer = slow('newer');
      const provers = keptProvers(() => new AWorker());
      const first = provers.run('prove', SPEND, new Uint8Array([1]), older);
      const second = provers.run('prove', OUTPUT, new Uint8Array([2]), newer);
      const [w1, w2] = twoMade();
      w1.says({ op: 'ready' });
      w2.says({ op: 'ready' });
      const askFor = (askId: number, n: number) =>
        kind === 'lookupKey'
          ? ({ op: 'lookupKey', askId, keyLocation: `place-${n}` } as const)
          : ({ op: 'getParams', askId, k: 10 + n } as const);
      const what = (n: number) => (kind === 'lookupKey' ? `place-${n}` : 10 + n);

      w2.says(askFor(0, 2));
      w1.says(askFor(0, 1));
      await settle();
      expect(older.asked).toEqual([what(1)]);
      expect(newer.asked).toEqual([what(2)]);
      older.gates[0]!.ok(one);
      newer.gates[0]!.ok(two);
      await settle();

      expect(w1.sent.filter((m) => opOf(m) === 'answer')).toEqual([
        { op: 'answer', askId: 0, ok: true, value: answered(one) }
      ]);
      expect(w2.sent.filter((m) => opOf(m) === 'answer')).toEqual([
        { op: 'answer', askId: 0, ok: true, value: answered(two) }
      ]);

      w1.says(askFor(1, 1));
      w2.says(askFor(1, 2));
      await settle();
      older.gates[1]!.no(new Error('the older was refused'));
      newer.gates[1]!.ok(three);
      await settle();

      expect(w1.sent.at(-1)).toEqual({
        op: 'answer',
        askId: 1,
        ok: false,
        error: expect.stringContaining('the older was refused')
      });
      expect(w2.sent.at(-1)).toEqual({ op: 'answer', askId: 1, ok: true, value: answered(three) });
      w1.says({ op: 'result', value: 'one' });
      w2.says({ op: 'result', value: 'two' });
      expect(await first).toBe('one');
      expect(await second).toBe('two');
    });
  }

  it('a key and a parameter file are moved to the worker that asked, not copied and kept', async () => {
    // RED WHEN: the thread that owns the workers posts a proving key by copy, so a second copy of every key stays in its memory
    const material = { proverKey: new Uint8Array([1, 2]), verifierKey: new Uint8Array([3]), ir: new Uint8Array([4]) };
    const params = new Uint8Array([5, 6, 7]);
    const keys = { lookupKey: vi.fn(async () => material), getParams: vi.fn(async () => params) };
    const provers = keptProvers(() => new AWorker());
    const proof = provers.run('prove', SPEND, new Uint8Array([1]), keys);
    const w = AWorker.made[0]!;
    w.says({ op: 'ready' });
    w.says({ op: 'lookupKey', askId: 0, keyLocation: SPEND });
    w.says({ op: 'getParams', askId: 1, k: 14 });
    await settle();
    const answers = w.sent.map((m, i) => [m, w.moved[i]] as const).filter(([m]) => opOf(m) === 'answer');
    expect(answers.map(([, t]) => t)).toEqual([
      [material.proverKey.buffer, material.verifierKey.buffer, material.ir.buffer],
      [params.buffer]
    ]);
    w.says({ op: 'result', value: 'proof' });
    expect(await proof).toBe('proof');
    provers.stop();
  });

  it("the buffers moved are each file's own, once each, and nothing for an answer that carries none", () => {
    // RED WHEN: one buffer is listed twice and the move throws, or an answer with no key moves something
    const shared = new Uint8Array([1, 2, 3]);
    expect(buffersOf({ proverKey: shared, verifierKey: shared, ir: new Uint8Array([4]) })).toHaveLength(2);
    expect(buffersOf(undefined)).toEqual([]);
    expect(buffersOf(new Uint8Array([9])).length).toBe(1);
  });
});

describe("A CALL MIDNIGHT.JS 5 BUILT IS PROVED BY THE WALLET'S BUILDERS", () => {
  /** An unproven transaction as Midnight.js 5 hands a built call over: a sealed v9 handle, not a ledger object. */
  const builtByMidnightJs = (tx: L.UnprovenTransaction) => LedgerTransaction.seal('v9', 'Unproven', tx);
  const asked: { op: string; keyLocation: string }[] = [];
  const workers = {
    run: vi.fn(async (op: string, keyLocation: string): Promise<unknown> => {
      asked.push({ op, keyLocation });
      throw new Error('the test worker holds no key');
    }),
    stop: () => undefined,
    idle: 0
  };

  it('a handle with nothing to prove comes back proved, as a handle, and is not refused', async () => {
    // RED WHEN: the builders' prover hands the handle to a service that takes only a ledger object, and refuses it
    const raw = L.Transaction.fromParts('undeployed');
    const proven = await builderProving(km('a'), { provers: workers })(builtByMidnightJs(raw));
    expect(LedgerTransaction.isLedgerTransaction(proven)).toBe(true);
    expect(proven.serialize().length).toBeGreaterThan(0);
  });

  it("a handle carrying a proof obligation reaches the wallet's own provers, keyed by its location", async () => {
    // RED WHEN: the handle is refused as built for an earlier ledger before any proof is asked for
    asked.length = 0;
    const keys = L.ZswapSecretKeys.fromSeed(new Uint8Array(32).fill(7));
    const coin = L.createShieldedCoinInfo(L.shieldedToken().raw, 5n);
    const output = L.ZswapOutput.new(coin, 0, keys.coinPublicKey, keys.encryptionPublicKey);
    const raw = L.Transaction.fromParts('undeployed', L.ZswapOffer.fromOutput(output, coin.type, coin.value));
    const proving = builderProving(km('a'), { provers: workers })(builtByMidnightJs(raw));
    await expect(proving).rejects.toThrow(/the test worker holds no key/);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked[0]!.keyLocation).toMatch(/output/);
  });
});
