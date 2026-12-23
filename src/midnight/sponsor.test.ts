/** The fee payer, against a recording stand-in for its wallet: what it balances, pays, sends, gives back and refuses. */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { classifySubmissionFailure, SubmissionFailure } from '@midnightntwrk/wallet-sdk/capabilities/submission';
import type { LifecycleEntry } from '@midnightntwrk/wallet-sdk/facade';
import { saysNothingWasSent } from 'vaults-core/core/jobs.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { FeeRefused } from 'vaults-core/midnight/fee-ceiling.js';
import {
  dustCannotDate,
  dustSyncFailed,
  lifecycleEntry,
  noKeyMaterial,
  refusedAtTheDoor,
  sponsorWalletStandIn
} from 'vaults-core/midnight/fee-payer-stand-ins.test-support.js';
import {
  AlreadyHandedIn,
  CUSTOMER_BALANCES,
  dustViewCovers,
  dustViewHeight,
  feeAnswerCodeOf,
  FeeNotPaid,
  type FeePayerView,
  NetworkRefused,
  poolRefusalOf,
  SPONSOR_BALANCES,
  type SponsorWalletHeld,
  VIEW_TIMING,
  type ViewTiming,
  WalletFeeSponsor
} from 'vaults-core/midnight/sponsor.js';
import { type Booking, CUSTOMER_TOKEN_KINDS, SPONSOR_TOKEN_KINDS } from 'vaults-core/midnight/wallet.js';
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
    submitTransaction: recorded('submitTransaction', () => 'tx_sponsored'),
    revert: recorded('revert', () => undefined),
    estimateFee: recorded('estimateFee', () => 7n),
    paidFee: recorded('paidFee', () => 9n),
    balances: () => Promise.resolve({ dust: 5_000n, night: 100n }),
    lifecycle: () => Promise.resolve([]),
    ...overrides
  });
  return { wallet, calls };
}

describe('WalletFeeSponsor', () => {
  /* RED WHEN: the fee payer balances any kind but DUST, which double-spends what the company already balanced. */
  it('balances DUST and nothing else', async () => {
    const ttl = new Date();
    const { wallet, calls } = fakeWallet();
    await new WalletFeeSponsor(wallet, CEILING).addFeeAndFinalise({ tx: 1 }, ttl);
    expect(argsOf(calls, 'balanceFinalizedTransaction')).toEqual([[{ tx: 1 }, { ttl, tokenKindsToBalance: ['dust'] }]]);
  });

  /* RED WHEN: the two parties' token kinds overlap, or either constant drifts from the wallet's own pair. */
  it('the two parties balance disjoint token kinds, the same ones the wallet module names', () => {
    expect(CUSTOMER_BALANCES.filter((k) => new Set<string>(SPONSOR_BALANCES).has(k))).toEqual([]);
    expect([...CUSTOMER_BALANCES, ...SPONSOR_BALANCES].sort()).toEqual(['dust', 'shielded', 'unshielded']);
    expect([...CUSTOMER_BALANCES]).toEqual([...CUSTOMER_TOKEN_KINDS]);
    expect([...SPONSOR_BALANCES]).toEqual([...SPONSOR_TOKEN_KINDS]);
  });

  /* RED WHEN: the fee is estimated after the balance books coins, or the recipe is handed back unproven. */
  it('estimates before it books, then proves and merges the balancing transaction', async () => {
    const { wallet, calls } = fakeWallet();
    const out = await new WalletFeeSponsor(wallet, CEILING).addFeeAndFinalise({ tx: 1 }, new Date());
    expect(methodsOf(calls)).toEqual(['estimateFee', 'balanceFinalizedTransaction', 'finalizeRecipe']);
    expect(out).toMatchObject({ submittable: true });
  });

  /* RED WHEN: an estimate that does not come back stops the payment, or is recorded as a number. */
  it('pays anyway when the estimate cannot be read, and records that it was not read', async () => {
    const recorded: { estimated: bigint | null }[] = [];
    const { wallet } = fakeWallet({ estimateFee: () => Promise.reject(new Error('the indexer would not answer')) });
    const sponsor = new WalletFeeSponsor(wallet, CEILING, undefined, { record: (e) => recorded.push(e) });
    await sponsor.addFeeAndFinalise({ tx: 1 }, new Date());
    await sponsor.submit({ done: true });
    expect(recorded.map((r) => r.estimated)).toEqual([null]);
  });

  /* RED WHEN: the record loses the company, the estimate taken before balancing, or the fee the chain charged. */
  it('records which company it paid for, and both numbers', async () => {
    const recorded: unknown[] = [];
    const { wallet } = fakeWallet();
    const sponsor = new WalletFeeSponsor(wallet, CEILING, undefined, { record: (e) => recorded.push(e) });
    sponsor.payingFor('acc_the_company');
    await sponsor.addFeeAndFinalise({ tx: 1 }, new Date());
    await sponsor.submit({ done: true });
    expect(recorded).toEqual([
      { at: expect.any(String), company: 'acc_the_company', estimated: 7n, actual: 9n, ref: 'tx_sponsored' }
    ]);
  });

  /* RED WHEN: `payingFor` stops clearing the last estimate, so it is filed against the next transaction. */
  it("does not file one transaction's estimate against the next one", async () => {
    const recorded: { company: string | null; estimated: bigint | null }[] = [];
    const { wallet } = fakeWallet();
    const sponsor = new WalletFeeSponsor(wallet, CEILING, undefined, { record: (e) => recorded.push(e) });
    sponsor.payingFor('acc_one');
    await sponsor.addFeeAndFinalise({ tx: 1 }, new Date());
    await sponsor.submit({ done: true });
    sponsor.payingFor('acc_two');
    await sponsor.submit({ done: true });
    expect(recorded.map((r) => [r.company, r.estimated])).toEqual([
      ['acc_one', 7n],
      ['acc_two', null]
    ]);
  });

  /* RED WHEN: a record or a charged-fee reading that fails turns a payment that landed into a failure. */
  it('a record that throws, or a charged fee that never comes back, leaves a payment that landed as landed', async () => {
    const throwing = fakeWallet();
    const disk = new WalletFeeSponsor(throwing.wallet, CEILING, undefined, {
      record: () => {
        throw new Error('the disk is full');
      }
    });
    await expect(disk.submit({ done: true })).resolves.toMatchObject({ ref: 'tx_sponsored' });
    const recorded: { actual: bigint | null }[] = [];
    const { wallet } = fakeWallet({ paidFee: () => Promise.reject(new Error('the indexer never answered')) });
    const sponsor = new WalletFeeSponsor(wallet, CEILING, undefined, { record: (e) => recorded.push(e) });
    await expect(sponsor.submit({ done: true })).resolves.toMatchObject({ ref: 'tx_sponsored' });
    expect(recorded.map((r) => r.actual)).toEqual([null]);
  });

  /* RED WHEN: the deadline the caller gave is not the one the estimate and the balance are given. */
  it("passes the caller's deadline through untouched", async () => {
    const ttl = new Date('2026-01-01T00:00:00Z');
    const { wallet, calls } = fakeWallet();
    await new WalletFeeSponsor(wallet, CEILING).addFeeAndFinalise({ tx: 1 }, ttl);
    expect(argsOf(calls, 'estimateFee')).toEqual([[{ tx: 1 }, ttl]]);
    expect(argsOf(calls, 'balanceFinalizedTransaction')[0]?.[1]).toMatchObject({ ttl });
  });

  /* RED WHEN: a payment is handed to the network more than once. */
  it('submits exactly once', async () => {
    const { wallet, calls } = fakeWallet();
    const ref = await new WalletFeeSponsor(wallet, CEILING).submit({ done: true });
    expect(argsOf(calls, 'submitTransaction')).toHaveLength(1);
    expect(ref.ref).toBe('tx_sponsored');
  });

  /* RED WHEN: the operator is not told the fee paid and the DUST left, or a failed balance read fails the payment. */
  it('reports the fee and the DUST left after paying, and still submits when the balance cannot be read', async () => {
    const seen: { fee?: bigint; remaining?: bigint }[] = [];
    const { wallet } = fakeWallet();
    await new WalletFeeSponsor(wallet, CEILING, (i) => seen.push(i)).submit({ done: true });
    expect(seen).toEqual([{ fee: 9n, remaining: 5_000n }]);
    const blind = fakeWallet({ balances: () => Promise.reject(new Error('indexer down')) });
    const ref = await new WalletFeeSponsor(blind.wallet, CEILING, () => undefined).submit({ done: true });
    expect(ref.ref).toBe('tx_sponsored');
  });

  /* RED WHEN: capacity reports only one of the two numbers; DUST regenerates from NIGHT, so both matter. */
  it('reports both DUST and NIGHT', async () => {
    const { wallet } = fakeWallet();
    expect(await new WalletFeeSponsor(wallet, CEILING).capacity()).toEqual({ dust: 5_000n, night: 100n });
  });
});

describe('what the fee payer gives back, and what it leaves to the wallet SDK', () => {
  /* RED WHEN: the fee payer releases again what the wallet SDK gives back itself when a proof fails. */
  it('releases nothing itself when proving the fee leg fails', async () => {
    const { wallet, calls } = fakeWallet({ finalizeRecipe: () => Promise.reject(new Error('the prover refused')) });
    await expect(new WalletFeeSponsor(wallet, CEILING).addFeeAndFinalise({ tx: 1 }, new Date())).rejects.toThrow(
      /the prover refused/
    );
    expect(methodsOf(calls)).not.toContain('revert');
  });

  /* RED WHEN: the fee payer releases a booking whose submission failed with a block that may hold it. */
  it('keeps the booking when a submission fails and a block may hold the transaction', async () => {
    const { wallet, calls } = fakeWallet({
      submitTransaction: () => Promise.reject(new Error('the node closed the socket'))
    });
    await expect(new WalletFeeSponsor(wallet, CEILING).submit({ tx: 1 })).rejects.toThrow(/the node closed the socket/);
    expect(methodsOf(calls)).not.toContain('revert');
  });

  /* RED WHEN: a release is made on the path where the transaction went out. */
  it('releases nothing when the transaction goes out', async () => {
    const { wallet, calls } = fakeWallet();
    const sponsor = new WalletFeeSponsor(wallet, CEILING);
    await sponsor.submit(await sponsor.addFeeAndFinalise({ tx: 1 }, new Date()));
    expect(methodsOf(calls)).not.toContain('revert');
  });

  /* RED WHEN: the balancing argument is dropped or widened, so its default pays the company's legs too. */
  it("never leaves the token kinds to the argument's own default", async () => {
    const { wallet, calls } = fakeWallet({
      finalizeRecipe: () => Promise.reject(new Error('stopped after balancing'))
    });
    await failureOf(new WalletFeeSponsor(wallet, CEILING).addFeeAndFinalise({ tx: 1 }, new Date()));
    expect(argsOf(calls, 'balanceFinalizedTransaction')[0]?.[1]).toMatchObject({ tokenKindsToBalance: ['dust'] });
  });
});

describe('a sponsor refuses to pay more than its ceiling', () => {
  /* RED WHEN: a fee whose estimate is over the ceiling is booked, or its refusal does not say nothing was sent. */
  it('refuses on the estimate before anything is booked, and says nothing was sent', async () => {
    const { wallet, calls } = fakeWallet({ estimateFee: () => Promise.resolve(1_001n) });
    const refusal = await failureOf(new WalletFeeSponsor(wallet, CEILING).addFeeAndFinalise({ tx: 1 }, new Date()));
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
    const refusal = await failureOf(new WalletFeeSponsor(wallet, CEILING).addFeeAndFinalise({ tx: 1 }, new Date()));
    expect(messageOf(refusal)).toMatch(/would spend 1001 SPECKs/);
    expect(saysNothingWasSent(refusal)).toBe(true);
    expect(methodsOf(calls)).not.toContain('submitTransaction');
  });

  /* RED WHEN: a fee refused after balancing leaves its booking standing, or another object is released. */
  it('releases what it booked when it refuses after balancing', async () => {
    const dear = { dear: true, intents: spending(2_000n) };
    const { wallet, calls } = fakeWallet({ finalizeRecipe: () => Promise.resolve(dear) });
    await failureOf(new WalletFeeSponsor(wallet, CEILING).addFeeAndFinalise({ tx: 1 }, new Date()));
    expect(argsOf(calls, 'revert')).toEqual([[dear]]);
  });

  /* RED WHEN: a release that fails on the ceiling refusal replaces the refusal with its own error. */
  it('still refuses with its own words when giving back what it booked fails', async () => {
    const { wallet } = fakeWallet({
      finalizeRecipe: () => Promise.resolve({ dear: true, intents: spending(2_000n) }),
      revert: () => Promise.reject(new Error('nothing to revert'))
    });
    const refusal = await failureOf(new WalletFeeSponsor(wallet, CEILING).addFeeAndFinalise({ tx: 1 }, new Date()));
    expect(refusal).toBeInstanceOf(FeeRefused);
    expect(messageOf(refusal)).toMatch(/would spend 2000 SPECKs/);
  });

  /* RED WHEN: an unreadable DUST spend is treated as zero or as a pass. */
  it('refuses a balanced transaction whose DUST spend cannot be read', async () => {
    const shapeless = { shapeless: true };
    const { wallet, calls } = fakeWallet({ finalizeRecipe: () => Promise.resolve(shapeless) });
    const refusal = await failureOf(new WalletFeeSponsor(wallet, CEILING).addFeeAndFinalise({ tx: 1 }, new Date()));
    expect(messageOf(refusal)).toMatch(/could not be read off it/);
    expect(argsOf(calls, 'revert')).toEqual([[shapeless]]);
  });

  /* RED WHEN: either comparison becomes strict, so a fee of exactly the ceiling is refused. */
  it('pays a transaction that costs exactly the ceiling', async () => {
    const { wallet, calls } = fakeWallet({
      estimateFee: () => Promise.resolve(1_000n),
      finalizeRecipe: () => Promise.resolve({ exact: true, intents: spending(400n, 600n) })
    });
    await expect(new WalletFeeSponsor(wallet, CEILING).addFeeAndFinalise({ tx: 1 }, new Date())).resolves.toMatchObject(
      {
        exact: true
      }
    );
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
    writeLimitMs: 1e12,
    sendReserveMs: 0,
    now: () => t,
    sleep: (ms) => {
      t += ms;
      onSleep(t);
      return Promise.resolve();
    }
  };
}

/** A finalised transaction the stand-in hands back, carrying its hash and its identifiers. */
const withHash = (hash: string) => ({
  submittable: true,
  intents: spending(5n),
  transactionHash: () => hash,
  identifiers: () => ['company', hash]
});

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
    await new WalletFeeSponsor(wallet, CEILING, undefined, undefined, timing).addFeeAndFinalise({ tx: 1 }, new Date());
    expect(appliedWhenBalanced).toBe(13n);
  });

  /* RED WHEN: a view one block short of the network counts as current. */
  it('a view one block short of the network is behind, with no tolerance', async () => {
    const { wallet, calls } = fakeWallet({ view: fakeView({ applied: 12n, tip: 13n }) });
    const e = await failureOf(
      new WalletFeeSponsor(wallet, CEILING, undefined, undefined, fakeTiming()).addFeeAndFinalise({ tx: 1 }, new Date())
    );
    expect(feeAnswerCodeOf(e)).toBe('fee-not-paid');
    expect(methodsOf(calls)).not.toContain('balanceFinalizedTransaction');
  });

  /* RED WHEN: a view that never gets there is waited for forever or paid from anyway, or its numbers are not noted. */
  it('refuses at the bound with nothing booked and nothing sent, and writes the numbers down', async () => {
    const view = fakeView({ applied: 10n, tip: 20n });
    const { wallet, calls } = fakeWallet({ view });
    const timing = fakeTiming();
    const e = await failureOf(
      new WalletFeeSponsor(wallet, CEILING, undefined, undefined, timing).addFeeAndFinalise({ tx: 1 }, new Date())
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
      new WalletFeeSponsor(wallet, CEILING, undefined, undefined, fakeTiming()).addFeeAndFinalise({ tx: 1 }, new Date())
    );
    expect(feeAnswerCodeOf(e)).toBe('fee-not-paid');
    expect(messageOf(e)).not.toMatch(/indexer/);
    expect(e).toMatchObject({ cause: expect.stringMatching(/the indexer is away/) });
    expect(methodsOf(calls)).not.toContain('balanceFinalizedTransaction');
  });

  /* RED WHEN: the next fee is balanced before the view shows the last payment, or that payment is kept per fee payer. */
  it('the next fee waits until the view shows the last payment the network accepted, across fee payers', async () => {
    const view = fakeView({ applied: 30n, tip: 30n });
    const { wallet } = fakeWallet({ view, finalizeRecipe: () => Promise.resolve(withHash('h-paid')) });
    const first = new WalletFeeSponsor(wallet, CEILING, undefined, undefined, fakeTiming());
    await first.submit(await first.addFeeAndFinalise({ tx: 1 }, new Date()));
    expect(view.lastAccepted).toBe('h-paid');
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
    await new WalletFeeSponsor(same, CEILING, undefined, undefined, timing).addFeeAndFinalise({ tx: 2 }, new Date());
    expect(shownWhenBalanced).toBe(true);
    expect(view.lastAccepted).toBeNull();
  });

  /* RED WHEN: a payment whose submission failed is waited for, so one dropped payment stops every fee after it. */
  it('a payment whose submission failed is never waited for', async () => {
    const view = fakeView({ applied: 30n, tip: 30n });
    const { wallet } = fakeWallet({
      view,
      finalizeRecipe: () => Promise.resolve(withHash('h-lost')),
      submitTransaction: () => Promise.reject(new Error('the socket closed'))
    });
    const sponsor = new WalletFeeSponsor(wallet, CEILING, undefined, undefined, fakeTiming());
    await expect(sponsor.submit(await sponsor.addFeeAndFinalise({ tx: 1 }, new Date()))).rejects.toThrow(
      'the socket closed'
    );
    expect(view.lastAccepted).toBeNull();
  });
});

describe("a refusal at the node's door is nothing sent, and a refused spend proof is answered once", () => {
  /* RED WHEN: the node's code is not found through the wallet SDK's failure, so every refusal reads as unknown. */
  it("reads the node's code from the error the wallet SDK throws, never from its words", async () => {
    const e = await refusedAtTheDoor(1010, 'Custom error: 170');
    expect(messageOf(e)).not.toMatch(/1010|170/);
    expect(poolRefusalOf(e)).toEqual({ custom: 170, text: '1010: refused: Custom error: 170' });
    expect(poolRefusalOf(await refusedAtTheDoor(1002, 'Runtime error'))).toEqual({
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

  /* RED WHEN: a refusal the wallet SDK reports beside a failed release is read as an outcome not known. */
  it('reads a refusal reported beside a failed release by the refusal', async () => {
    const refusal = await refusedAtTheDoor(1002, 'Runtime error');
    const both = new AggregateError(
      [refusal, new Error('a wallet could not give its booking back')],
      'released in part'
    );
    expect(poolRefusalOf(both)).toEqual({ custom: null, text: '1002: refused: Runtime error' });
  });

  /* RED WHEN: a transaction the node refused at its door is reported as possibly landed, or released twice. */
  it('a refusal the wallet SDK has already released is network-refused, released nowhere else, and not sent again', async () => {
    const refusal = await refusedAtTheDoor(1002, 'Runtime error');
    let sent = 0;
    const { wallet, calls } = fakeWallet({
      finalizeRecipe: () => Promise.resolve(withHash('h1')),
      submitTransaction: () => {
        sent += 1;
        return Promise.reject(refusal);
      },
      lifecycle: () => Promise.resolve([lifecycleEntry(['company', 'h1'], { _tag: 'Reverted' })])
    });
    const sponsor = new WalletFeeSponsor(wallet, CEILING);
    const e = await failureOf(sponsor.submit(await sponsor.addFeeAndFinalise({ tx: 1 }, new Date())));
    expect(e).toBeInstanceOf(NetworkRefused);
    expect(feeAnswerCodeOf(e)).toBe('network-refused');
    expect(messageOf(e)).toMatch(/nothing was lost/);
    expect(sent).toBe(1);
    expect(SubmissionFailure.$is('NotIncluded')(classifySubmissionFailure(refusal))).toBe(true);
    expect(methodsOf(calls)).not.toContain('revert');
  });

  /** A fee payer whose one hand-in is refused at the door while the wallet SDK's records read `entries`. */
  const refusedWith = async (entries: LifecycleEntry[]) => {
    const refusal = await refusedAtTheDoor(1002, 'Runtime error');
    const { wallet, calls } = fakeWallet({
      finalizeRecipe: () => Promise.resolve(withHash('h1')),
      submitTransaction: () => Promise.reject(refusal),
      lifecycle: () => Promise.resolve(entries)
    });
    const sponsor = new WalletFeeSponsor(wallet, CEILING);
    const ttl = new Date(Date.now() + 5 * 60_000 - 1_000);
    return { e: await failureOf(sponsor.submit(await sponsor.addFeeAndFinalise({ tx: 1 }, ttl))), calls };
  };

  /* RED WHEN: payroll releases a refused fee the wallet SDK kept, or tells the person nothing was lost while it is held. */
  it('leaves a refused fee the wallet SDK still holds held, and says the fee service waits for its deadline', async () => {
    const { e, calls } = await refusedWith([
      lifecycleEntry(['company', 'h0'], { _tag: 'Finalized' }),
      lifecycleEntry(['company', 'h1'], { _tag: 'Submitted' })
    ]);
    expect(e).toBeInstanceOf(NetworkRefused);
    expect(messageOf(e)).toBe(
      "the network did not take this step in, so it was not sent and cannot land. No fee was paid, but the fee set aside for it stays held until the step's deadline passes in about 5 minutes, and the fee service cannot pay another fee until then: try the step again after that."
    );
    expect(e).toMatchObject({ cause: '1002: refused: Runtime error' });
    expect(methodsOf(calls)).not.toContain('revert');
  });

  /* RED WHEN: another payment's record still awaiting an answer makes this refused fee read as held. */
  it("reads a refused fee as held only by its own record, never another payment's", async () => {
    const { e, calls } = await refusedWith([
      lifecycleEntry(['company', 'h0'], { _tag: 'Submitted' }),
      lifecycleEntry(['company', 'h1'], { _tag: 'Reverted' })
    ]);
    expect(messageOf(e)).toBe(
      'the network did not take this step in, so it was not sent and cannot land. No fee was paid, so nothing was lost: try the step again.'
    );
    expect(methodsOf(calls)).not.toContain('revert');
  });

  /* RED WHEN: a record that cannot be read lets the person be told the fee was let go. */
  it('reads a refused fee as held when the records cannot be read', async () => {
    const refusal = await refusedAtTheDoor(1002, 'Runtime error');
    const { wallet } = fakeWallet({
      finalizeRecipe: () => Promise.resolve(withHash('h1')),
      submitTransaction: () => Promise.reject(refusal),
      lifecycle: () => Promise.reject(new Error('the store is closed'))
    });
    const sponsor = new WalletFeeSponsor(wallet, CEILING);
    const e = await failureOf(sponsor.submit(await sponsor.addFeeAndFinalise({ tx: 1 }, new Date())));
    expect(messageOf(e)).toMatch(/stays held until the step's deadline passes in about 1 minute,/);
  });

  /* RED WHEN: a refused spend proof is not paid again, or the page is given the refused transaction's hash. */
  it('a refused spend proof is balanced again from the same transaction and sent once more', async () => {
    const refusal = await refusedAtTheDoor(1010, 'Custom error: 170');
    let made = 0;
    const sent: unknown[] = [];
    const { wallet, calls } = fakeWallet({
      finalizeRecipe: () => {
        made += 1;
        return Promise.resolve(withHash(`h${made}`));
      },
      submitTransaction: (tx: unknown) => {
        sent.push(tx);
        return sent.length === 1 ? Promise.reject(refusal) : Promise.resolve('ref-again');
      }
    });
    const sponsor = new WalletFeeSponsor(wallet, CEILING);
    const ref = await sponsor.submit(await sponsor.addFeeAndFinalise({ tx: 'the same' }, new Date()));
    expect(ref).toMatchObject({ ref: 'ref-again', transactionHash: 'h2' });
    expect(argsOf(calls, 'balanceFinalizedTransaction').map((a) => a[0])).toEqual([
      { tx: 'the same' },
      { tx: 'the same' }
    ]);
    expect(sent).toMatchObject([{ identifiers: expect.any(Function) }, { identifiers: expect.any(Function) }]);
    expect(sent.map((tx) => (tx === sent[0] ? 'first' : 'second'))).toEqual(['first', 'second']);
  });

  /* RED WHEN: a second refused spend proof is answered with a third attempt. */
  it('a second refused spend proof is network-refused and not sent a third time', async () => {
    const refusal = await refusedAtTheDoor(1010, 'Custom error: 170');
    let made = 0;
    let sent = 0;
    const { wallet } = fakeWallet({
      finalizeRecipe: () => {
        made += 1;
        return Promise.resolve(withHash(`h${made}`));
      },
      submitTransaction: () => {
        sent += 1;
        return Promise.reject(refusal);
      }
    });
    const sponsor = new WalletFeeSponsor(wallet, CEILING);
    const e = await failureOf(sponsor.submit(await sponsor.addFeeAndFinalise({ tx: 1 }, new Date())));
    expect(feeAnswerCodeOf(e)).toBe('network-refused');
    expect(messageOf(e)).toMatch(/^the network did not take this step in/);
    expect(e).toMatchObject({ cause: '1010: refused: Custom error: 170' });
    expect(sent).toBe(2);
  });

  /* RED WHEN: a transaction already handed in is sent again, or its second refusal is read as nothing sent. */
  it('never hands the same transaction in twice, and never says the second time that nothing was sent', async () => {
    let sent = 0;
    const { wallet } = fakeWallet({
      finalizeRecipe: () => Promise.resolve(withHash('h-once')),
      submitTransaction: () => {
        sent += 1;
        return Promise.reject(new Error('the socket closed'));
      }
    });
    const sponsor = new WalletFeeSponsor(wallet, CEILING);
    const tx = await sponsor.addFeeAndFinalise({ tx: 1 }, new Date());
    await expect(sponsor.submit(tx)).rejects.toThrow('the socket closed');
    const again = await failureOf(sponsor.submit(tx));
    expect(again).toBeInstanceOf(AlreadyHandedIn);
    expect(saysNothingWasSent(again)).toBe(false);
    expect(sent).toBe(1);
  });

  /* RED WHEN: a failure after the door is reported as nothing sent. */
  it('any other failure of the submission is raised as it came, because it may have landed', async () => {
    const pooled = await refusedAtTheDoor(1013);
    const { wallet } = fakeWallet({ submitTransaction: () => Promise.reject(pooled) });
    const sponsor = new WalletFeeSponsor(wallet, CEILING);
    const e = await failureOf(sponsor.submit(await sponsor.addFeeAndFinalise({ tx: 1 }, new Date())));
    expect(e).toBe(pooled);
    expect(saysNothingWasSent(e)).toBe(false);
  });
});

describe('after a refused spend proof, paying again never reads as possibly landed', () => {
  /** A wallet whose every hand-in is refused for its spend proof, and whose second balance does what the test says. */
  const refusedThen = async (secondBalance: () => Promise<unknown>, overrides: object = {}) => {
    const refusal = await refusedAtTheDoor(1010, 'Custom error: 170');
    let balanced = 0;
    let made = 0;
    return fakeWallet({
      balanceFinalizedTransaction: (tx: unknown) => {
        balanced += 1;
        return balanced === 1 ? Promise.resolve({ from: tx }) : secondBalance();
      },
      finalizeRecipe: () => {
        made += 1;
        return Promise.resolve(withHash(`h${made}`));
      },
      submitTransaction: () => Promise.reject(refusal),
      ...overrides
    });
  };

  /* RED WHEN: a second balance that fails is raised as it came, so the step reads as one that may have landed. */
  it('a second balance that cannot be made is a fee not paid, and nothing sent', async () => {
    const { wallet } = await refusedThen(() => Promise.reject(new Error('could not balance dust')));
    const sponsor = new WalletFeeSponsor(wallet, CEILING);
    const e = await failureOf(sponsor.submit(await sponsor.addFeeAndFinalise({ tx: 1 }, new Date())));
    expect(saysNothingWasSent(e)).toBe(true);
    expect(feeAnswerCodeOf(e)).toBe('fee-not-paid');
    expect(messageOf(e)).toMatch(/could not be paid again, so it was not sent\. No fee was paid, so nothing was lost/);
    expect(e).toMatchObject({ cause: new Error('could not balance dust') });
  });

  /* RED WHEN: a ceiling refusal on the second balance is given a code that tells the person to try again. */
  it('a second balance over the ceiling keeps its own words and no code', async () => {
    let estimate = 7n;
    const { wallet } = await refusedThen(() => Promise.resolve({ from: 'dear' }), {
      estimateFee: () => Promise.resolve(estimate)
    });
    const sponsor = new WalletFeeSponsor(wallet, CEILING);
    const first = await sponsor.addFeeAndFinalise({ tx: 1 }, new Date());
    estimate = 5_000n;
    const e = await failureOf(sponsor.submit(first));
    expect(e).toBeInstanceOf(FeeRefused);
    expect(saysNothingWasSent(e)).toBe(true);
    expect(feeAnswerCodeOf(e)).toBeNull();
  });

  /* RED WHEN: the second wait is given its full bound however long the write has run, so the write runs overdue. */
  it('the second wait is bounded by the time left in the write, keeping room to send', async () => {
    const view = fakeView({ applied: 10n, tip: 10n });
    const refusal = await refusedAtTheDoor(1010, 'Custom error: 170');
    let made = 0;
    const { wallet, calls } = fakeWallet({
      view,
      finalizeRecipe: () => {
        made += 1;
        return Promise.resolve(withHash(`h${made}`));
      },
      submitTransaction: () => {
        view.state.tip = 99n;
        return Promise.reject(refusal);
      }
    });
    const timing: ViewTiming = { ...fakeTiming(), writeLimitMs: 100_000, sendReserveMs: 35_000 };
    const sponsor = new WalletFeeSponsor(wallet, CEILING, undefined, undefined, timing);
    sponsor.payingFor('acc_1');
    await timing.sleep(40_000);
    const e = await failureOf(sponsor.submit(await sponsor.addFeeAndFinalise({ tx: 1 }, new Date())));
    expect(feeAnswerCodeOf(e)).toBe('fee-not-paid');
    expect(timing.now()).toBe(65_000);
    expect(argsOf(calls, 'balanceFinalizedTransaction')).toHaveLength(1);
  });

  /* RED WHEN: a write with no time left still pays again, past the time a write is given. */
  it('with no time left in the write, it does not pay again', async () => {
    const view = fakeView({ applied: 10n, tip: 10n });
    const refusal = await refusedAtTheDoor(1010, 'Custom error: 170');
    const { wallet, calls } = fakeWallet({
      view,
      finalizeRecipe: () => Promise.resolve(withHash('h')),
      submitTransaction: () => Promise.reject(refusal)
    });
    const timing: ViewTiming = { ...fakeTiming(), writeLimitMs: 100_000, sendReserveMs: 35_000 };
    const sponsor = new WalletFeeSponsor(wallet, CEILING, undefined, undefined, timing);
    sponsor.payingFor('acc_1');
    await timing.sleep(70_000);
    const e = await failureOf(sponsor.submit(await sponsor.addFeeAndFinalise({ tx: 1 }, new Date())));
    expect(feeAnswerCodeOf(e)).toBe('fee-not-paid');
    expect(messageOf(e)).toMatch(/no time was left to pay it again/);
    expect(argsOf(calls, 'balanceFinalizedTransaction')).toHaveLength(1);
  });

  /* RED WHEN: the bound a write is given drifts from the limit after which the lane counts a write as overdue. */
  it('uses the same limit as the lane', async () => {
    const { WRITE_OVERDUE_AFTER_MS } = await import('../wiring/chain.js');
    expect(VIEW_TIMING.writeLimitMs).toBe(WRITE_OVERDUE_AFTER_MS);
  });
});

describe('a step that may already be on the chain, and a history that never shows a payment', () => {
  /* RED WHEN: a refusal of an intent the chain already holds is read as nothing sent, so a landed step is tried again. */
  it('a refusal naming an intent the chain already holds is raised as it came, never as nothing sent', async () => {
    const already = await refusedAtTheDoor(1010, 'Custom error: 244');
    expect(poolRefusalOf(already)).toBeNull();
    const { wallet } = fakeWallet({ submitTransaction: () => Promise.reject(already) });
    const sponsor = new WalletFeeSponsor(wallet, CEILING);
    const e = await failureOf(sponsor.submit(await sponsor.addFeeAndFinalise({ tx: 1 }, new Date())));
    expect(e).toBe(already);
    expect(saysNothingWasSent(e)).toBe(false);
  });

  /* RED WHEN: a history that never shows the last payment refuses every fee after it, or forgets it silently. */
  it('refuses one fee when the view is at the tip but its history never shows the last payment, then forgets it', async () => {
    const view = fakeView({ applied: 30n, tip: 30n });
    view.lastAccepted = 'h-never-shown';
    const { wallet, calls } = fakeWallet({ view });
    const timing = fakeTiming();
    const sponsor = new WalletFeeSponsor(wallet, CEILING, undefined, undefined, timing);
    const e = await failureOf(sponsor.addFeeAndFinalise({ tx: 1 }, new Date()));
    expect(feeAnswerCodeOf(e)).toBe('fee-not-paid');
    expect(methodsOf(calls)).not.toContain('balanceFinalizedTransaction');
    expect(view.lastAccepted).toBeNull();
    expect(view.notes.join('\n')).toMatch(/h-never-shown/);
    const before = timing.now();
    await sponsor.addFeeAndFinalise({ tx: 2 }, new Date());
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
      new WalletFeeSponsor(wallet, CEILING, undefined, undefined, fakeTiming(), held).addFeeAndFinalise(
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
    await new WalletFeeSponsor(wallet, CEILING, undefined, undefined, fakeTiming(), held).addFeeAndFinalise(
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
        new WalletFeeSponsor(wallet, CEILING, undefined, undefined, fakeTiming(), held).addFeeAndFinalise(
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
    await new WalletFeeSponsor(first.wallet, CEILING, undefined, undefined, fakeTiming(), held).addFeeAndFinalise(
      { tx: 1 },
      new Date()
    );
    expect(methodsOf(first.calls)).not.toContain('balanceFinalizedTransaction');
    expect(methodsOf(rebuilt.calls)).toContain('balanceFinalizedTransaction');
    expect(shownAsked).toEqual(['hash-of-the-last-payment']);
  });

  /* RED WHEN: a rebuilt wallet takes over while the old wallet still awaits an answer for a fee it made. */
  it('a rebuilt wallet takes over only once the old wallet awaits no answer, however long that takes', async () => {
    let entries: LifecycleEntry[] = [lifecycleEntry(['company', 'h1'], { _tag: 'Submitted' })];
    const first = fakeWallet({ lifecycle: () => Promise.resolve(entries) });
    const rebuilt = fakeWallet();
    const timing = fakeTiming();
    const sponsor = new WalletFeeSponsor(
      first.wallet,
      CEILING,
      undefined,
      undefined,
      timing,
      heldBy(() => rebuilt.wallet)
    );
    await timing.sleep(60 * 60_000);
    await sponsor.addFeeAndFinalise({ tx: 1 }, new Date());
    expect(rebuilt.calls).toEqual([]);
    entries = [lifecycleEntry(['company', 'h1'], { _tag: 'Rejected', reason: { _tag: 'TTLPassed' } })];
    await sponsor.addFeeAndFinalise({ tx: 2 }, new Date());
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
    const finished = await sponsor.addFeeAndFinalise({ tx: 1 }, new Date());
    ready = true;
    await sponsor.addFeeAndFinalise({ tx: 2 }, new Date());
    expect(methodsOf(rebuilt.calls)).toContain('balanceFinalizedTransaction');
    if (!isBooking(finished)) throw new Error('the stand-in handed back no booking');
    await sponsor.release(finished);
    expect(argsOf(first.calls, 'revert')).toEqual([[finished]]);
    expect(argsOf(rebuilt.calls, 'revert')).toEqual([]);
  });

  /* RED WHEN: a payment paid again after a refused spend proof is paid by the refused wallet, or it is stopped twice. */
  it('a refused spend proof followed by a hand-over is paid again by the new wallet, the old one stopped once', async () => {
    const refusal = await refusedAtTheDoor(1010, 'Custom error: 170');
    const events: string[] = [];
    const second = fakeWallet({
      view: fakeView({ applied: 13n, tip: 13n }),
      finalizeRecipe: () => {
        events.push('new paid');
        return Promise.resolve(withHash('h2'));
      },
      submitTransaction: () => {
        events.push('new sent');
        return Promise.resolve('ref-new');
      }
    });
    let ready = false;
    const held = heldBy(() => {
      if (!ready) return null;
      events.push('old stopped');
      return second.wallet;
    });
    const first = fakeWallet({
      view: fakeView({ applied: 13n, tip: 13n }),
      finalizeRecipe: () => {
        events.push('old paid');
        return Promise.resolve(withHash('h1'));
      },
      submitTransaction: () => {
        events.push('old sent');
        ready = true;
        return Promise.reject(refusal);
      }
    });
    const sponsor = new WalletFeeSponsor(first.wallet, CEILING, undefined, undefined, fakeTiming(), held);
    const ref = await sponsor.submit(await sponsor.addFeeAndFinalise({ tx: 'the same' }, new Date()));
    expect(ref).toMatchObject({ ref: 'ref-new', transactionHash: 'h2' });
    expect(events).toEqual(['old paid', 'old sent', 'old stopped', 'new paid', 'new sent']);
    expect(argsOf(first.calls, 'balanceFinalizedTransaction')).toHaveLength(1);
    expect(argsOf(second.calls, 'balanceFinalizedTransaction')).toHaveLength(1);
  });

  /* RED WHEN: a hand-over is asked for anywhere but at the start of a payment, while a send may be awaited. */
  it('a hand-over is asked for only when a fee is about to be paid, never while a payment is sent or given back', async () => {
    let asked = 0;
    const held = heldBy(() => {
      asked += 1;
      return null;
    });
    const { wallet } = fakeWallet();
    const sponsor = new WalletFeeSponsor(wallet, CEILING, undefined, undefined, fakeTiming(), held);
    const finished = await sponsor.addFeeAndFinalise({ tx: 1 }, new Date());
    expect(asked).toBe(1);
    await sponsor.submit(finished);
    const another: unknown = { another: 'booking' };
    if (isBooking(another)) await sponsor.release(another);
    sponsor.payingFor('acc_1');
    expect(asked).toBe(1);
    await sponsor.addFeeAndFinalise({ tx: 2 }, new Date());
    expect(asked).toBe(2);
  });
});
