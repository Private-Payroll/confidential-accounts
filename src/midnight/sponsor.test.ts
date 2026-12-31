/** The fee payer, against a recording stand-in for its wallet: what it balances, pays, sends, gives back and refuses. */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { LifecycleEntry } from '@midnightntwrk/wallet-sdk/facade';
import { saysNothingWasSent } from 'vaults-core/core/nothing-was-sent.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { FeeRefused } from 'vaults-core/midnight/fee-ceiling.js';
import {
  dustCannotDate,
  dustSyncFailed,
  heldAsItIs,
  letGoLater,
  lifecycleEntry,
  neverReached,
  noKeyMaterial,
  refusedAtTheDoor,
  sponsorWalletStandIn
} from 'vaults-core/midnight/fee-payer-stand-ins.test-support.js';
import {
  dustViewCovers,
  dustViewHeight,
  type FeePayerView,
  type ViewTiming
} from 'vaults-core/midnight/fee-payer-view.js';
import { mayLandUntil } from 'vaults-core/midnight/intent-lifetime.js';
import { poolRefusalOf } from 'vaults-core/midnight/node-refusal.js';
import { FeeNotPaid, type SponsorWalletHeld, WalletFeeSponsor } from 'vaults-core/midnight/sponsor.js';
import type { Booking } from 'vaults-core/midnight/token-kinds.js';
import { describe, expect, it } from 'vitest';

/** A ceiling well above what the stand-in spends, so the cases that are not about it pass. */
const CEILING = { perTransaction: 1_000n };

/** A balanced transaction as the ledger shapes one: intents, DUST actions, spends with their fee. */
const spending = (...fees: bigint[]) => new Map([[1, { dustActions: { spends: fees.map((vFee) => ({ vFee })) } }]]);

interface Call {
  method: string;
  args: unknown[];
}

const methodsOf = (calls: Call[]): string[] => calls.map((c) => c.method);
const isBooking = (x: unknown): x is Booking => typeof x === 'object' && x !== null;
const argsOf = (calls: Call[], method: string): unknown[][] =>
  calls.filter((c) => c.method === method).map((c) => c.args);
const failureOf = (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    () => {
      throw new Error('it did not fail');
    },
    (e: unknown) => e
  );

/** A recording stand-in for the fee payer's wallet; each test replaces only the steps it is about. */
function fakeWallet(overrides: object = {}) {
  const calls: Call[] = [];
  const recorded =
    (method: string, answer: (...args: unknown[]) => unknown) =>
    (...args: unknown[]): Promise<unknown> => {
      calls.push({ method, args });
      return Promise.resolve(answer(...args));
    };
  const wallet = sponsorWalletStandIn({
    handleOf: (tx: unknown) => tx,
    ledgerTransactionOf: (tx: unknown) => tx,
    balanceFinalizedTransaction: recorded('balanceFinalizedTransaction', (tx) => ({
      type: 'FINALIZED_TRANSACTION',
      originalTransaction: tx,
      balancingTransaction: 'unproven'
    })),
    finalizeRecipe: recorded('finalizeRecipe', (recipe) => ({
      submittable: true,
      from: recipe,
      intents: spending(5n)
    })),
    revert: recorded('revert', () => undefined),
    estimateFee: recorded('estimateFee', () => 7n),
    paidFee: recorded('paidFee', () => 9n),
    balances: () => Promise.resolve({ dust: 5_000n, night: 100n }),
    lifecycle: () => Promise.resolve([]),
    ...overrides
  });
  return { wallet, calls };
}

/** A finalised transaction the stand-in hands back, carrying its hash and its identifiers. */
const withHash = (hash: string) => ({
  submittable: true,
  intents: spending(5n),
  transactionHash: () => hash,
  identifiers: () => ['company', hash]
});

/** A wallet whose history already shows the transaction it pays for. */
const onTheChain = (overrides: object = {}) => {
  const view = fakeView({ applied: 30n, tip: 30n });
  view.shown.add('h-landed');
  return fakeWallet({ view, finalizeRecipe: () => Promise.resolve(withHash('h-landed')), ...overrides });
};

/** A fee paid, and what the payer reads of it on the chain. */
const paidAndLanded = async (sponsor: WalletFeeSponsor): Promise<boolean | null | undefined> => {
  const { finalised } = await sponsor.addFeeToHandBack({ tx: 1 }, new Date());
  return sponsor.landed?.(finalised, new Date());
};

describe('WalletFeeSponsor', () => {
  /* RED WHEN: the fee payer balances any kind but DUST, which double-spends what the company already balanced. */
  it('balances DUST and nothing else', async () => {
    const ttl = new Date();
    const { wallet, calls } = fakeWallet();
    await new WalletFeeSponsor(wallet, CEILING).addFeeToHandBack({ tx: 1 }, ttl);
    expect(argsOf(calls, 'balanceFinalizedTransaction')).toEqual([[{ tx: 1 }, { ttl, tokenKindsToBalance: ['dust'] }]]);
  });

  /* RED WHEN: the fee is estimated after the balance books coins, or the recipe is handed back unproven. */
  it('estimates before it books, then proves and merges the balancing transaction', async () => {
    const { wallet, calls } = fakeWallet();
    const out = await new WalletFeeSponsor(wallet, CEILING).addFeeToHandBack({ tx: 1 }, new Date());
    expect(methodsOf(calls)).toEqual(['estimateFee', 'balanceFinalizedTransaction', 'finalizeRecipe']);
    expect(out).toMatchObject({ finalised: { submittable: true } });
  });

  /* RED WHEN: an estimate that does not come back stops the payment, or is recorded as a number. */
  it('pays anyway when the estimate cannot be read, and records that it was not read', async () => {
    const recorded: { estimated: bigint | null }[] = [];
    const w = onTheChain({ estimateFee: () => Promise.reject(new Error('the indexer would not answer')) });
    const sponsor = new WalletFeeSponsor(w.wallet, CEILING, undefined, { record: (e) => recorded.push(e) });
    await paidAndLanded(sponsor);
    expect(recorded.map((r) => r.estimated)).toEqual([null]);
  });

  /* RED WHEN: the record loses the company, the estimate taken before balancing, or the fee the chain charged; or is
   * written before the chain shows the transaction, or twice. */
  it('records which company it paid for, and both numbers, once the chain shows it', async () => {
    const recorded: unknown[] = [];
    const w = onTheChain();
    const sponsor = new WalletFeeSponsor(w.wallet, CEILING, undefined, { record: (e) => recorded.push(e) });
    sponsor.payingFor('acc_the_company');
    const { finalised } = await sponsor.addFeeToHandBack({ tx: 1 }, new Date());
    expect(recorded).toEqual([]);
    sponsor.payingFor('acc_the_next_one');
    expect(await sponsor.landed?.(finalised, new Date())).toBe(true);
    expect(await sponsor.landed?.(finalised, new Date())).toBe(true);
    expect(recorded).toEqual([
      { at: expect.any(String), company: 'acc_the_company', estimated: 7n, actual: 9n, ref: 'h-landed' }
    ]);
  });

  /* RED WHEN: a record or a charged-fee reading that fails turns a payment that landed into a failure. */
  it('a record that throws, or a charged fee that never comes back, leaves a payment that landed as landed', async () => {
    const disk = new WalletFeeSponsor(onTheChain().wallet, CEILING, undefined, {
      record: () => {
        throw new Error('the disk is full');
      }
    });
    expect(await paidAndLanded(disk)).toBe(true);
    const recorded: { actual: bigint | null }[] = [];
    const w = onTheChain({ paidFee: () => Promise.reject(new Error('the indexer never answered')) });
    const sponsor = new WalletFeeSponsor(w.wallet, CEILING, undefined, { record: (e) => recorded.push(e) });
    expect(await paidAndLanded(sponsor)).toBe(true);
    expect(recorded.map((r) => r.actual)).toEqual([null]);
  });

  /* RED WHEN: the deadline the caller gave is not the one the estimate and the balance are given. */
  it("passes the caller's deadline through untouched", async () => {
    const ttl = new Date('2026-01-01T00:00:00Z');
    const { wallet, calls } = fakeWallet();
    await new WalletFeeSponsor(wallet, CEILING).addFeeToHandBack({ tx: 1 }, ttl);
    expect(argsOf(calls, 'estimateFee')).toEqual([[{ tx: 1 }, ttl]]);
    expect(argsOf(calls, 'balanceFinalizedTransaction')[0]?.[1]).toMatchObject({ ttl });
  });

  /* RED WHEN: the operator is not told the fee paid and the DUST left, or a failed balance read hides what landed. */
  it('reports the fee and the DUST left once the chain shows the payment', async () => {
    const seen: { fee?: bigint; remaining?: bigint }[] = [];
    await paidAndLanded(new WalletFeeSponsor(onTheChain().wallet, CEILING, (i) => seen.push(i)));
    expect(seen).toEqual([{ fee: 9n, remaining: 5_000n }]);
    const blind = onTheChain({ balances: () => Promise.reject(new Error('indexer down')) });
    expect(await paidAndLanded(new WalletFeeSponsor(blind.wallet, CEILING, () => undefined))).toBe(true);
  });

  /* RED WHEN: the fee payer is given a way to send what it paid for: the wallet that made a transaction sends it. */
  it('has nothing to send a transaction with', async () => {
    const { wallet } = fakeWallet();
    expect(Reflect.has(new WalletFeeSponsor(wallet, CEILING), 'submit')).toBe(false);
    expect(Reflect.has(wallet, 'submitTransaction')).toBe(false);
  });
});

describe('what the fee payer gives back, and what it leaves to the wallet SDK', () => {
  /* RED WHEN: the fee payer releases again what the wallet SDK gives back itself when a proof fails. */
  it('releases nothing itself when proving the fee leg fails', async () => {
    const { wallet, calls } = fakeWallet({ finalizeRecipe: () => Promise.reject(new Error('the prover refused')) });
    await expect(new WalletFeeSponsor(wallet, CEILING).addFeeToHandBack({ tx: 1 }, new Date())).rejects.toThrow(
      /the prover refused/
    );
    expect(methodsOf(calls)).not.toContain('revert');
  });

  /* RED WHEN: the balancing argument is dropped or widened, so its default pays the company's legs too. */
  it("never leaves the token kinds to the argument's own default", async () => {
    const { wallet, calls } = fakeWallet({
      finalizeRecipe: () => Promise.reject(new Error('stopped after balancing'))
    });
    await failureOf(new WalletFeeSponsor(wallet, CEILING).addFeeToHandBack({ tx: 1 }, new Date()));
    expect(argsOf(calls, 'balanceFinalizedTransaction')[0]?.[1]).toMatchObject({ tokenKindsToBalance: ['dust'] });
  });
});

describe('a sponsor refuses to pay more than its ceiling', () => {
  /* RED WHEN: a fee whose estimate is over the ceiling is booked, or its refusal does not say nothing was sent. */
  it('refuses on the estimate before anything is booked, and says nothing was sent', async () => {
    const { wallet, calls } = fakeWallet({ estimateFee: () => Promise.resolve(1_001n) });
    const refusal = await failureOf(new WalletFeeSponsor(wallet, CEILING).addFeeToHandBack({ tx: 1 }, new Date()));
    expect(messageOf(refusal)).toMatch(/expected to cost 1001 SPECKs/);
    expect(saysNothingWasSent(refusal)).toBe(true);
    expect(methodsOf(calls)).not.toContain('balanceFinalizedTransaction');
  });

  /* RED WHEN: the committed-amount check after the proof is removed, so an unread estimate lets any fee through. */
  it('refuses on what the balanced transaction would spend, with no estimate at all', async () => {
    const { wallet, calls } = fakeWallet({
      estimateFee: () => Promise.reject(new Error('the estimate did not come back')),
      finalizeRecipe: () => Promise.resolve({ dear: true, intents: spending(600n, 401n) })
    });
    const refusal = await failureOf(new WalletFeeSponsor(wallet, CEILING).addFeeToHandBack({ tx: 1 }, new Date()));
    expect(messageOf(refusal)).toMatch(/would spend 1001 SPECKs/);
    expect(saysNothingWasSent(refusal)).toBe(true);
    expect(methodsOf(calls)).not.toContain('submitTransaction');
  });

  /* RED WHEN: a fee refused after balancing leaves its booking standing, or another object is released. */
  it('releases what it booked when it refuses after balancing', async () => {
    const dear = { dear: true, intents: spending(2_000n) };
    const { wallet, calls } = fakeWallet({ finalizeRecipe: () => Promise.resolve(dear) });
    await failureOf(new WalletFeeSponsor(wallet, CEILING).addFeeToHandBack({ tx: 1 }, new Date()));
    expect(argsOf(calls, 'revert')).toEqual([[dear]]);
  });

  /* RED WHEN: a release that fails on the ceiling refusal replaces the refusal with its own error. */
  it('still refuses with its own words when giving back what it booked fails', async () => {
    const { wallet } = fakeWallet({
      finalizeRecipe: () => Promise.resolve({ dear: true, intents: spending(2_000n) }),
      revert: () => Promise.reject(new Error('nothing to revert'))
    });
    const refusal = await failureOf(new WalletFeeSponsor(wallet, CEILING).addFeeToHandBack({ tx: 1 }, new Date()));
    expect(refusal).toBeInstanceOf(FeeRefused);
    expect(messageOf(refusal)).toMatch(/would spend 2000 SPECKs/);
  });

  /* RED WHEN: an unreadable DUST spend is treated as zero or as a pass. */
  it('refuses a balanced transaction whose DUST spend cannot be read', async () => {
    const shapeless = { shapeless: true };
    const { wallet, calls } = fakeWallet({ finalizeRecipe: () => Promise.resolve(shapeless) });
    const refusal = await failureOf(new WalletFeeSponsor(wallet, CEILING).addFeeToHandBack({ tx: 1 }, new Date()));
    expect(messageOf(refusal)).toMatch(/could not be read off it/);
    expect(argsOf(calls, 'revert')).toEqual([[shapeless]]);
  });

  /* RED WHEN: either comparison becomes strict, so a fee of exactly the ceiling is refused. */
  it('pays a transaction that costs exactly the ceiling', async () => {
    const { wallet, calls } = fakeWallet({
      estimateFee: () => Promise.resolve(1_000n),
      finalizeRecipe: () => Promise.resolve({ exact: true, intents: spending(400n, 600n) })
    });
    await expect(new WalletFeeSponsor(wallet, CEILING).addFeeToHandBack({ tx: 1 }, new Date())).resolves.toMatchObject({
      finalised: { exact: true }
    });
    expect(methodsOf(calls)).not.toContain('revert');
  });

  /* RED WHEN: the constructor's ceiling guard is removed. */
  it('is not built without a ceiling', () => {
    const { wallet } = fakeWallet();
    expect(() => new WalletFeeSponsor(wallet, { perTransaction: 0n })).toThrow(
      /no ceiling on what one transaction may spend/
    );
  });
});

/** A view the test moves by hand: where it has got, where the network is, which payments its history shows. */
function fakeView(start: { applied: bigint | null; tip: bigint }) {
  const notes: string[] = [];
  const shown = new Set<string>();
  const state = { applied: start.applied, tip: start.tip, tipFails: false };
  const view: FeePayerView & { notes: string[]; shown: Set<string>; state: typeof state } = {
    notes,
    shown,
    state,
    lastAccepted: null,
    applied: () => state.applied,
    tip: () => (state.tipFails ? Promise.reject(new Error('the indexer is away')) : Promise.resolve(state.tip)),
    shows: (h: string) => Promise.resolve(shown.has(h)),
    numbers: () => `dust applied ${state.applied ?? 0n} of ${state.tip}; 3 coins free to spend`,
    note: (line: string) => {
      notes.push(line);
    }
  };
  return view;
}

/** A clock that only moves when the fee payer sleeps, and a hook run at every sleep. */
function fakeTiming(onSleep: (sleptMs: number) => void = () => undefined): ViewTiming {
  let t = 0;
  return {
    waitMs: 45_000,
    pollMs: 1_000,
    now: () => t,
    sleep: (ms) => {
      t += ms;
      onSleep(t);
      return Promise.resolve();
    }
  };
}

describe('the fee payer pays one fee at a time, from a view that is current', () => {
  /* RED WHEN: a fee is balanced from a view that has not reached the network's newest block. */
  it('waits until its view reaches the network before it balances', async () => {
    const view = fakeView({ applied: 10n, tip: 13n });
    let appliedWhenBalanced: bigint | null = null;
    const { wallet } = fakeWallet({
      view,
      balanceFinalizedTransaction: (tx: unknown) => {
        appliedWhenBalanced = view.state.applied;
        return Promise.resolve({ from: tx });
      }
    });
    const timing = fakeTiming((t) => {
      if (t >= 3_000) view.state.applied = 13n;
    });
    await new WalletFeeSponsor(wallet, CEILING, undefined, undefined, timing).addFeeToHandBack({ tx: 1 }, new Date());
    expect(appliedWhenBalanced).toBe(13n);
  });

  /* RED WHEN: a view one block short of the network counts as current. */
  it('a view one block short of the network is behind, with no tolerance', async () => {
    const { wallet, calls } = fakeWallet({ view: fakeView({ applied: 12n, tip: 13n }) });
    const e = await failureOf(
      new WalletFeeSponsor(wallet, CEILING, undefined, undefined, fakeTiming()).addFeeToHandBack({ tx: 1 }, new Date())
    );
    expect(e).toBeInstanceOf(FeeNotPaid);
    expect(methodsOf(calls)).not.toContain('balanceFinalizedTransaction');
  });

  /* RED WHEN: a view that never gets there is waited for forever or paid from anyway, or its numbers are not noted. */
  it('refuses at the bound with nothing booked and nothing sent, and writes the numbers down', async () => {
    const view = fakeView({ applied: 10n, tip: 20n });
    const { wallet, calls } = fakeWallet({ view });
    const timing = fakeTiming();
    const e = await failureOf(
      new WalletFeeSponsor(wallet, CEILING, undefined, undefined, timing).addFeeToHandBack({ tx: 1 }, new Date())
    );
    expect(e).toBeInstanceOf(FeeNotPaid);
    expect(saysNothingWasSent(e)).toBe(true);
    expect(timing.now()).toBe(45_000);
    expect(messageOf(e)).toBe(
      'the fee service could not pay this fee because its view of the network is not up to date. No fee was paid and nothing was sent, so nothing was lost: try the step again in a minute.'
    );
    expect(e).toMatchObject({ cause: expect.stringMatching(/behind the indexer's block 20 \(dust applied 10 of 20/) });
    expect(methodsOf(calls)).not.toContain('balanceFinalizedTransaction');
    expect(view.notes.join('\n')).toContain('dust applied 10 of 20');
  });

  /* RED WHEN: a tip the indexer did not give is taken as reached. */
  it('refuses when the indexer cannot say how far the network has got', async () => {
    const view = fakeView({ applied: 10n, tip: 10n });
    view.state.tipFails = true;
    const { wallet, calls } = fakeWallet({ view });
    const e = await failureOf(
      new WalletFeeSponsor(wallet, CEILING, undefined, undefined, fakeTiming()).addFeeToHandBack({ tx: 1 }, new Date())
    );
    expect(e).toBeInstanceOf(FeeNotPaid);
    expect(messageOf(e)).not.toMatch(/indexer/);
    expect(e).toMatchObject({ cause: expect.stringMatching(/the indexer is away/) });
    expect(methodsOf(calls)).not.toContain('balanceFinalizedTransaction');
  });

  /* RED WHEN: the next fee is balanced before the view shows the last payment, or that payment is kept per fee payer. */
  it('the next fee waits until the view shows the last payment seen on the chain, across fee payers', async () => {
    const view = fakeView({ applied: 30n, tip: 30n });
    const { wallet } = fakeWallet({ view, finalizeRecipe: () => Promise.resolve(withHash('h-paid')) });
    const first = new WalletFeeSponsor(wallet, CEILING, undefined, undefined, fakeTiming());
    await first.addFeeToHandBack({ tx: 1 }, new Date());
    view.lastAccepted = 'h-paid';
    let shownWhenBalanced: boolean | null = null;
    const { wallet: same } = fakeWallet({
      view,
      balanceFinalizedTransaction: (tx: unknown) => {
        shownWhenBalanced = view.shown.has('h-paid');
        return Promise.resolve({ from: tx });
      }
    });
    const timing = fakeTiming((t) => {
      if (t >= 2_000) view.shown.add('h-paid');
    });
    await new WalletFeeSponsor(same, CEILING, undefined, undefined, timing).addFeeToHandBack({ tx: 2 }, new Date());
    expect(shownWhenBalanced).toBe(true);
    expect(view.lastAccepted).toBeNull();
  });
});

describe("a refusal at the node's door", () => {
  /* RED WHEN: the node's code is not found through the wallet SDK's failure, so every refusal reads as unknown. */
  it("reads the node's code from the error the wallet SDK throws, never from its words", async () => {
    const e = await refusedAtTheDoor(1010, 'Custom error: 170');
    expect(messageOf(e)).not.toMatch(/1010|170/);
    expect(poolRefusalOf(e)).toEqual({
      when: 'at-the-door',
      custom: 170,
      text: '1010: refused: Custom error: 170'
    });
    expect(poolRefusalOf(await refusedAtTheDoor(1002, 'Runtime error'))).toEqual({
      when: 'at-the-door',
      custom: null,
      text: '1002: refused: Runtime error'
    });
  });

  /* RED WHEN: a code that leaves the transaction's fate open, an intent already on chain, or plain words reads as refused. */
  it('reads no other code as refused at the door, nor an intent the network already holds, nor plain words', async () => {
    for (const code of [1012, 1013, 1040]) expect(poolRefusalOf(await refusedAtTheDoor(code)), String(code)).toBeNull();
    expect(poolRefusalOf(await refusedAtTheDoor(1010, 'Custom error: 230'))).toBeNull();
    expect(poolRefusalOf(new Error('1010: Invalid Transaction: Custom error: 170'))).toBeNull();
  });

  /* RED WHEN: the node letting go of a transaction it had taken in reads as a refusal at its door, so a call that may land is told as not sent. */
  it('tells a refusal at the door from one that came after the node had taken the transaction in', async () => {
    for (const later of [await letGoLater('invalid'), await letGoLater('usurped')]) {
      expect(poolRefusalOf(later)?.when).toBe('later');
      /* RED WHEN: a transaction the node let go of is told in words that name no reason. */
      expect(poolRefusalOf(later)?.text).toMatch(/invalid|usurped/u);
    }
    expect(poolRefusalOf(await neverReached())?.when).toBe('at-the-door');
  });

  /* RED WHEN: a refusal the wallet SDK reports beside a failed release is read as an outcome not known. */
  it('reads a refusal reported beside a failed release by the refusal', async () => {
    const refusal = await refusedAtTheDoor(1002, 'Runtime error');
    const both = new AggregateError(
      [refusal, new Error('a wallet could not give its booking back')],
      'released in part'
    );
    expect(poolRefusalOf(both)).toEqual({ when: 'at-the-door', custom: null, text: '1002: refused: Runtime error' });
  });
});

describe('a history that never shows a payment', () => {
  /* RED WHEN: a history that never shows the last payment refuses every fee after it, or forgets it silently. */
  it('refuses one fee when the view is at the tip but its history never shows the last payment, then forgets it', async () => {
    const view = fakeView({ applied: 30n, tip: 30n });
    view.lastAccepted = 'h-never-shown';
    const { wallet, calls } = fakeWallet({ view });
    const timing = fakeTiming();
    const sponsor = new WalletFeeSponsor(wallet, CEILING, undefined, undefined, timing);
    const e = await failureOf(sponsor.addFeeToHandBack({ tx: 1 }, new Date()));
    expect(e).toBeInstanceOf(FeeNotPaid);
    expect(methodsOf(calls)).not.toContain('balanceFinalizedTransaction');
    expect(view.lastAccepted).toBeNull();
    expect(view.notes.join('\n')).toMatch(/h-never-shown/);
    const before = timing.now();
    await sponsor.addFeeToHandBack({ tx: 2 }, new Date());
    expect(methodsOf(calls)).toContain('balanceFinalizedTransaction');
    expect(timing.now()).toBe(before);
  });
});

const viewReading = (applied: bigint, highest: bigint, height: bigint, connected = true) => ({
  appliedIndex: applied,
  highestRelevantWalletIndex: highest,
  highestIndex: height,
  isConnected: connected,
  isStrictlyComplete: () => connected && applied === highest
});

describe('the block a DUST view covers', () => {
  /* RED WHEN: a view part-way through a pass, disconnected, or never finished is said to cover a block. */
  it('is the height of its last finished pass, and only while it reports itself complete', () => {
    expect(dustViewHeight(viewReading(9n, 9n, 120n))).toBe(120n);
    expect(dustViewHeight(viewReading(8n, 9n, 120n))).toBeNull();
    expect(dustViewHeight(viewReading(9n, 9n, 120n, false))).toBeNull();
    expect(dustViewHeight(viewReading(9n, 9n, 0n))).toBeNull();
    expect(dustViewHeight(undefined)).toBeNull();
    expect(dustViewHeight({ highestIndex: 5n })).toBeNull();
  });

  /* RED WHEN: a view one block short of the network's newest block counts as covering it. */
  it('covers a block only at or past it', () => {
    expect(dustViewCovers(120n, 120n)).toBe(true);
    expect(dustViewCovers(121n, 120n)).toBe(true);
    expect(dustViewCovers(119n, 120n)).toBe(false);
    expect(dustViewCovers(null, 0n)).toBe(false);
  });
});

/** Where a test's fee payer wallet is held: what it hands over next, and where a rebuild asked for is written. */
const heldBy = (next: SponsorWalletHeld['next'], recover: SponsorWalletHeld['recover'] = () => undefined) => ({
  ...heldAsItIs,
  next,
  recover
});

describe('a fee payer found stuck or failing is built again, and taken over only between two payments', () => {
  /* RED WHEN: a view that stays behind refuses fees forever without anything building the wallet again. */
  it('a view that stays behind starts a rebuild, and this fee is still refused with nothing sent', async () => {
    const asked: string[] = [];
    const { wallet } = fakeWallet({ view: fakeView({ applied: 10n, tip: 20n }) });
    const held = heldBy(
      () => null,
      (why) => asked.push(why)
    );
    const e = await failureOf(
      new WalletFeeSponsor(wallet, CEILING, undefined, undefined, fakeTiming(), held).addFeeToHandBack(
        { tx: 1 },
        new Date()
      )
    );
    expect(saysNothingWasSent(e)).toBe(true);
    expect(asked).toEqual(["its view of the network's DUST stayed behind the indexer's block 20"]);
  });

  /* RED WHEN: a view that reaches the network in time starts a rebuild it does not need. */
  it('a view that reaches the network starts no rebuild', async () => {
    const asked: string[] = [];
    const { wallet } = fakeWallet({ view: fakeView({ applied: 13n, tip: 13n }) });
    const held = heldBy(
      () => null,
      (why) => asked.push(why)
    );
    await new WalletFeeSponsor(wallet, CEILING, undefined, undefined, fakeTiming(), held).addFeeToHandBack(
      { tx: 1 },
      new Date()
    );
    expect(asked).toEqual([]);
  });

  /* RED WHEN: the installed DUST wallet stops raising the tag the stand-in raises, which no export lets the code check. */
  it('the tag the stand-in for undatable DUST raises is the one the installed DUST wallet raises', () => {
    const entry = fileURLToPath(import.meta.resolve('@midnightntwrk/wallet-sdk-dust-wallet'));
    expect(readFileSync(join(dirname(entry), 'SpendTime.js'), 'utf8')).toContain(
      "Data.TaggedError('DustTreesNotAtBlock')"
    );
  });

  /* RED WHEN: a rebuild is asked for on a DUST failure other than trees at no recent block or no keys held. */
  it('a balancing the wallet cannot date, or a wallet holding no keys, starts a rebuild; no other failure does', async () => {
    const cases: [() => Promise<unknown>, string[]][] = [
      [dustCannotDate, ['its DUST could not date a spend']],
      [noKeyMaterial, ['its DUST could not date a spend']],
      [dustSyncFailed, []],
      [() => Promise.resolve(new Error('Wallet.Sync: No Dust spend can be dated yet')), []]
    ];
    for (const [failure, expected] of cases) {
      const asked: string[] = [];
      const rejection = await failure();
      const { wallet } = fakeWallet({
        view: fakeView({ applied: 13n, tip: 13n }),
        balanceFinalizedTransaction: () => Promise.reject(rejection)
      });
      const held = heldBy(
        () => null,
        (why) => asked.push(why)
      );
      await failureOf(
        new WalletFeeSponsor(wallet, CEILING, undefined, undefined, fakeTiming(), held).addFeeToHandBack(
          { tx: 1 },
          new Date()
        )
      );
      expect(asked, messageOf(rejection)).toEqual(expected);
    }
  });

  /* RED WHEN: a rebuilt wallet is not taken over, or the payment the old view had not shown is forgotten. */
  it('the next payment is made by the rebuilt wallet, which still waits for the payment the old one had not shown', async () => {
    const oldView = fakeView({ applied: 13n, tip: 13n });
    oldView.lastAccepted = 'hash-of-the-last-payment';
    const newView = fakeView({ applied: 13n, tip: 13n });
    const shownAsked: string[] = [];
    newView.shows = (h: string) => {
      shownAsked.push(h);
      return Promise.resolve(true);
    };
    const rebuilt = fakeWallet({ view: newView });
    let handed = false;
    const held = heldBy(() => {
      if (handed) return null;
      handed = true;
      return rebuilt.wallet;
    });
    const first = fakeWallet({ view: oldView });
    await new WalletFeeSponsor(first.wallet, CEILING, undefined, undefined, fakeTiming(), held).addFeeToHandBack(
      { tx: 1 },
      new Date()
    );
    expect(methodsOf(first.calls)).not.toContain('balanceFinalizedTransaction');
    expect(methodsOf(rebuilt.calls)).toContain('balanceFinalizedTransaction');
    expect(shownAsked).toEqual(['hash-of-the-last-payment']);
  });

  /* RED WHEN: a rebuilt wallet takes over while the old one still awaits an answer for a fee it made, or the old gives another. */
  it('a rebuilt wallet takes over only once the old wallet awaits no answer, and no fee is given until then', async () => {
    let entries: LifecycleEntry[] = [lifecycleEntry(['company', 'h1'], { _tag: 'Submitted' })];
    const first = fakeWallet({ lifecycle: () => Promise.resolve(entries) });
    const rebuilt = fakeWallet();
    const timing = fakeTiming();
    const sponsor = new WalletFeeSponsor(first.wallet, CEILING, undefined, undefined, timing, {
      ...heldBy(() => rebuilt.wallet),
      waits: () => true
    });
    await timing.sleep(60 * 60_000);
    const refused = await failureOf(sponsor.addFeeToHandBack({ tx: 1 }, new Date()));
    expect(refused).toBeInstanceOf(FeeNotPaid);
    expect(saysNothingWasSent(refused)).toBe(true);
    expect([first.calls, rebuilt.calls]).toEqual([[], []]);
    entries = [lifecycleEntry(['company', 'h1'], { _tag: 'Rejected', reason: { _tag: 'TTLPassed' } })];
    await sponsor.addFeeToHandBack({ tx: 2 }, new Date());
    expect(methodsOf(rebuilt.calls)).toContain('balanceFinalizedTransaction');
  });

  /* RED WHEN: a record that ended by this machine's clock frees the coin of a fee that a late block may still hold. */
  it('waits out the margin after the last deadline when only the clock says a fee is over', async () => {
    const byTheClock: LifecycleEntry[] = [
      lifecycleEntry(['company', 'h1'], { _tag: 'Rejected', reason: { _tag: 'TTLPassed' } })
    ];
    const first = fakeWallet({ lifecycle: () => Promise.resolve(byTheClock) });
    const rebuilt = fakeWallet();
    const timing = fakeTiming();
    const ends = timing.now();
    const sponsor = new WalletFeeSponsor(first.wallet, CEILING, undefined, undefined, timing, {
      ...heldBy(() => rebuilt.wallet),
      waits: () => true,
      lastFeeEnds: () => ends
    });
    const refused = await failureOf(sponsor.addFeeToHandBack({ tx: 1 }, new Date()));
    expect(refused).toMatchObject({ until: mayLandUntil(ends) });
    await timing.sleep(mayLandUntil(ends) - ends + 1);
    await sponsor.addFeeToHandBack({ tx: 2 }, new Date());
    expect(methodsOf(rebuilt.calls)).toContain('balanceFinalizedTransaction');
  });

  /* RED WHEN: a booking made by the old wallet is given back to the rebuilt one, which does not hold it. */
  it('a booking is given back by the wallet that made it, after a hand-over too', async () => {
    const rebuilt = fakeWallet();
    const first = fakeWallet();
    let ready = false;
    const sponsor = new WalletFeeSponsor(
      first.wallet,
      CEILING,
      undefined,
      undefined,
      fakeTiming(),
      heldBy(() => (ready ? rebuilt.wallet : null))
    );
    const { finalised: finished } = await sponsor.addFeeToHandBack({ tx: 1 }, new Date());
    ready = true;
    await sponsor.addFeeToHandBack({ tx: 2 }, new Date());
    expect(methodsOf(rebuilt.calls)).toContain('balanceFinalizedTransaction');
    if (!isBooking(finished)) throw new Error('the stand-in handed back no booking');
    await sponsor.release(finished);
    expect(argsOf(first.calls, 'revert')).toEqual([[finished]]);
    expect(argsOf(rebuilt.calls, 'revert')).toEqual([]);
  });

  /* RED WHEN: a hand-over is asked for anywhere but at the start of a payment, while a send may be awaited. */
  it('a hand-over is asked for only when a fee is about to be paid, never while one is given back', async () => {
    let asked = 0;
    const held = heldBy(() => {
      asked += 1;
      return null;
    });
    const { wallet } = fakeWallet();
    const sponsor = new WalletFeeSponsor(wallet, CEILING, undefined, undefined, fakeTiming(), held);
    await sponsor.addFeeToHandBack({ tx: 1 }, new Date());
    expect(asked).toBe(1);
    const another: unknown = { another: 'booking' };
    if (isBooking(another)) await sponsor.release(another);
    sponsor.payingFor('acc_1');
    expect(asked).toBe(1);
    await sponsor.addFeeToHandBack({ tx: 2 }, new Date());
    expect(asked).toBe(2);
  });
});
