/** The account's half of a batch of up to four payees, run offline against the real compiled contract: what it refuses and what it records. */
import { describe, expect, it } from 'vitest';

import { pureCircuits as P } from '../managed/contract/index.js';
import { pureCircuits as V } from '../managed-vault/contract/index.js';
import {
  A,
  approvedRunOn,
  B,
  BATCH_LEAF_PIN,
  batchLeaf,
  bytes,
  fill4,
  hex,
  NOW,
  paidMarks,
  type Pay,
  pay,
  payeeLeaf,
  TOKEN,
  ZERO
} from './a-batch-of-payees.js';
import { AccountSimulator } from './simulator.js';

/* The account's half of a batch needs no vault in front of it: the simulator calls it as the vault would. */
describe("the account's half of a batch", () => {
  const anAccountWithItsVault = async () => {
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    sim.at(NOW);
    const self = bytes(0xa1);
    await sim.adoptVault(self, [A, B]);
    return { sim, self };
  };

  it('THE ACCOUNT ITSELF REFUSES A BATCH WITH NO PLACE THAT PAYS, AND AN UNUSED PLACE CARRYING AN AMOUNT', async () => {
    const w = await anAccountWithItsVault();
    const p = pay(0x0a, 10n, 0xe7);
    const live = {
      live: true,
      details: V.payoutDetails(p.recipient, TOKEN, p.amount, p.blinding),
      nonce: p.nonce,
      amount: p.amount
    };
    const dead = (amount: bigint) => ({ live: false, details: ZERO, nonce: ZERO, amount });
    type Slot = typeof live;
    /* Each run approves exactly the batch leaf the shape below makes, so only the check under test can refuse it. */
    const approvedAs = async (slots: Slot[], seed: number) => {
      const leaves = slots.map((x) => (x.live ? payeeLeaf(w, p) : ZERO));
      const amounts = slots.map((x) => x.amount);
      return approvedRunOn(
        w.sim,
        [{ leaf: P.batchLeafOf(leaves, amounts), amount: amounts.reduce((t, a) => t + a, 0n) }],
        seed,
        w.self
      );
    };
    /* The account's step, called on its own: the vault's checks are not in front of it. */
    const record = (r: Awaited<ReturnType<typeof approvedAs>>, slots: Slot[]) =>
      w.sim.recordBatchFromVault(r.base, w.self, slots, TOKEN, r.pathFor(0));
    const nobody = [dead(0n), dead(0n), dead(0n), dead(0n)];
    const carrying = [live, dead(5n), dead(0n), dead(0n)];
    /* RED WHEN the account accepts a batch none of whose places pays, even one a run approved. */
    await expect(record(await approvedAs(nobody, 522), nobody)).rejects.toThrow(
      /a batch with no place that pays records no payment/
    );
    /* RED WHEN an unused place may carry an amount into the batch's total, even one a run approved. */
    await expect(record(await approvedAs(carrying, 523), carrying)).rejects.toThrow(
      /either pays someone something or is unused/
    );
    const fine = [live, dead(0n), dead(0n), dead(0n)];
    await record(await approvedAs(fine, 524), fine);
    expect(paidMarks(w, payeeLeaf(w, p), p.nonce)).toEqual([true, true]);
  });

  it('THE ACCOUNT ITSELF REFUSES A BATCH CHANGED FROM THE ONE ITS RUN APPROVED', async () => {
    const w = await anAccountWithItsVault();
    const ps = [pay(0x0a, 50n, 0xe8), pay(0x0b, 60n, 0xe9)];
    const r = await approvedRunOn(w.sim, [batchLeaf(w, ps)], 525, w.self);
    const slots = (places: Pay[]) =>
      fill4(places).map((x) => ({
        live: x.live,
        details: x.live ? V.payoutDetails(x.recipient, TOKEN, x.amount, x.blinding) : ZERO,
        nonce: x.nonce,
        amount: x.amount
      }));
    /* RED WHEN the account takes a batch without checking it against the run's root, at another amount here. */
    await expect(
      w.sim.recordBatchFromVault(r.base, w.self, slots([{ ...ps[0]!, amount: 51n }, ps[1]!]), TOKEN, r.pathFor(0))
    ).rejects.toThrow(/that batch is not in the approved run/);
    await w.sim.recordBatchFromVault(r.base, w.self, slots(ps), TOKEN, r.pathFor(0));
  });

  it('THE BATCH LEAF IS ITS OWN KIND, UNDER TAG 19, AND ITS VALUE IS PINNED', () => {
    const leaves = [bytes(1), bytes(2), ZERO, ZERO];
    const amounts = [5n, 7n, 0n, 0n];
    /* RED WHEN the batch leaf's tag, its order of fields, or its hash changes: every run raised over batches would stop paying. */
    expect(hex(P.batchLeafOf(leaves, amounts))).toBe(BATCH_LEAF_PIN);
    /* RED WHEN a batch of one is the same value as that payee's own leaf, so one could be paid as the other. */
    const own = P.payoutLeaf(bytes(3), bytes(4));
    expect(hex(P.batchLeafOf([own, ZERO, ZERO, ZERO], [5n, 0n, 0n, 0n]))).not.toBe(hex(own));
  });
});
