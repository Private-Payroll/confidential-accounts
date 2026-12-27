/** Fees of one payer are added one at a time: the payer keeps whose transaction it pays for on itself, so two at once
 * would file the first company's fee against the second, beyond recovery from a shielded transaction. */
import { sponsorWalletStandIn } from 'vaults-core/midnight/fee-payer-stand-ins.test-support.js';
import type { FeePayer } from 'vaults-core/midnight/ledger.js';
import { WalletFeeSponsor } from 'vaults-core/midnight/sponsor.js';
import type { SponsoredFee } from 'vaults-core/midnight/sponsored-fees.js';
import { describe, expect, it } from 'vitest';

import { aLaneThrough } from '../server/company-vaults.test-support.js';
import { finishedUntil, inAnHour } from './a-finished-transaction.test-support.js';

/** A promise and the functions that settle it, so a test decides when a fee is added. */
const gate = () => {
  let open!: () => void;
  let fail!: (e: Error) => void;
  const p = new Promise<void>((res, rej) => {
    open = res;
    fail = rej;
  });
  return { p, open, fail };
};
const tick = () => new Promise((r) => setTimeout(r, 5));

/** A payer whose first fee waits on `first`, recording each company it is told of and each fee it is asked for. */
const holdingTheFirst = (first: Promise<void>) => {
  const named: string[] = [];
  let asked = 0;
  const payer: FeePayer = {
    oneAtATime: true,
    payingFor: (id) => {
      named.push(id);
    },
    addFeeToHandBack: async (tx) => {
      asked += 1;
      if (asked === 1) await first;
      return { finalised: tx };
    }
  };
  return { payer, named, asked: () => asked };
};

describe('fees of one payer wait their turn', () => {
  /** RED WHEN: a fee is asked for at once instead of waiting behind the lane. */
  it('the second fee is not named or asked for until the first has settled', async () => {
    const first = gate();
    const { payer, named, asked } = holdingTheFirst(first.p);
    const ledger = aLaneThrough(payer);
    const tx = finishedUntil(inAnHour());
    const both = [ledger.feeAddedTo('a', 'a call', tx), ledger.feeAddedTo('b', 'a call', tx)];
    await tick();
    expect(asked(), 'the second fee was asked for while the first was being added').toBe(1);
    expect(named, 'the second company was named while the first was being paid for').toEqual(['a']);
    first.open();
    await Promise.all(both);
    expect(named).toEqual(['a', 'b']);
  });

  /** RED WHEN: the lane is kept on the ledger object rather than keyed on the fee payer. */
  it('two ledgers over the same fee payer queue behind each other', async () => {
    const first = gate();
    const { payer, asked } = holdingTheFirst(first.p);
    const tx = finishedUntil(inAnHour());
    const both = [aLaneThrough(payer), aLaneThrough(payer)].map((l) => l.feeAddedTo('a', 'a call', tx));
    await tick();
    expect(asked(), 'a second ledger over the same wallet did not wait').toBe(1);
    first.open();
    await Promise.all(both);
    expect(asked()).toBe(2);
  });

  /** RED WHEN: the lane stores the fee's own promise, so a failed one rejects those behind it with its error. */
  it('a fee that fails lets the next one go, and keeps its own error', async () => {
    const first = gate();
    const { payer, named } = holdingTheFirst(first.p);
    const ledger = aLaneThrough(payer);
    const tx = finishedUntil(inAnHour());
    const a = ledger.feeAddedTo('a', 'a call', tx);
    const b = ledger.feeAddedTo('b', 'a call', tx);
    first.fail(new Error('the proof server went away'));
    await expect(a).rejects.toThrow('the proof server went away');
    await expect(b).resolves.toHaveProperty('tx');
    expect(named).toEqual(['a', 'b']);
  });

  /** RED WHEN: the queue is removed, and the first payment is recorded against the second company. */
  it('two companies paid for at once are each recorded against their own payment', async () => {
    const records: SponsoredFee[] = [];
    /* The two transactions are told apart by their own bytes, as nothing on a shielded one says whose it is. */
    const [forA, forB] = [finishedUntil(inAnHour()), finishedUntil(new Date(inAnHour().getTime() + 60_000))];
    const refOf = (tx: unknown) => (tx === forA ? 'ref-a' : 'ref-b');
    const wallet = sponsorWalletStandIn({
      handleOf: (tx: unknown) => tx,
      ledgerTransactionOf: (tx: unknown) => ({ intents: new Map(), transactionHash: () => refOf(tx) }),
      estimateFee: async () => 100n,
      balanceFinalizedTransaction: async (tx: unknown) => ({ recipe: tx }),
      finalizeRecipe: async (r: { recipe: unknown }) => {
        await tick();
        return r.recipe;
      },
      revert: async () => undefined,
      paidFee: async (ref: string) => (ref === 'ref-a' ? 90n : 80n),
      balances: async () => ({ dust: 0n, night: 0n }),
      lifecycle: async () => [],
      view: {
        applied: () => 1n,
        tip: async () => 1n,
        shows: async () => true,
        numbers: () => '',
        note: () => undefined,
        lastAccepted: null
      }
    });
    const payer = new WalletFeeSponsor(wallet, { perTransaction: 1_000n }, undefined, {
      record: (e) => {
        records.push(e);
      }
    });
    const ledger = aLaneThrough(payer);
    await Promise.all([ledger.feeAddedTo('a', 'a call', forA), ledger.feeAddedTo('b', 'a call', forB)]);
    for (const tx of [forA, forB]) await payer.landed?.(tx, inAnHour());
    const byRef = Object.fromEntries(records.map((r) => [r.ref, r]));
    expect(byRef['ref-a']?.company, 'the first payment was filed against another company').toBe('a');
    expect(byRef['ref-b']?.company).toBe('b');
    expect(String(byRef['ref-a']?.actual)).toBe('90');
  });
});
