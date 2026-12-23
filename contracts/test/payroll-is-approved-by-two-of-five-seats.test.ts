/** Two of five seats raise, approve and pay a payroll run on the compiled account by both routes to a bar of two
 * (threshold two, or a run raised needing two); the other three never sign. The devices' path is in `src/server`. */
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import type { PayoutLeafInput } from 'vaults-core/midnight/payout-tree.js';
import { describe, expect, it } from 'vitest';

import { pureCircuits } from '../managed/contract/index.js';
import { AccountSimulator, type Change, change, payoutTreeOf, privateStateFor, sumArgsOf } from './simulator.js';

const [A, B, C, D, E] = [1, 2, 3, 4, 5].map((n) => privateStateFor(n));
const PAYROLL = new Uint8Array(32).fill(0xa1);
const NOW = 1_800_000_000;
const OPENS = BigInt(NOW - 3_600);
const CLOSES = BigInt(NOW + 3_600);
const carrying = (sim: AccountSimulator, d: ReturnType<typeof privateStateFor>, c: Change) => sim.applying(d, c);
const payments: PayoutLeafInput[] = [1, 2, 3].map((i) => ({
  details: toHex(new Uint8Array(32).fill(i)),
  nonce: toHex(new Uint8Array(32).fill(i + 100))
}));

describe('two of five seats run the payroll on the contract, at a bar of two', () => {
  it('at an account threshold of two, a run raised by one seat and approved by one more is paid, and the other three seats are never asked to sign', async () => {
    const sim = await AccountSimulator.liveAccount([A!, B!, C!, D!, E!], 2n);
    sim.at(NOW);
    await sim.adoptVault(PAYROLL, [A!, B!]);
    const c = change(0n, 51);
    const tree = payoutTreeOf(payments);
    await sim
      .as(carrying(sim, A!, c))
      .proposeRun({ root: fromHex(tree.root), payees: tree.payees, from: OPENS, until: CLOSES, vault: PAYROLL });
    const id = sim.proposalId(
      pureCircuits.runPayload(fromHex(tree.root), tree.payees, OPENS, CLOSES, 0n),
      c.salt,
      PAYROLL
    );
    const claim = (i: number) => ({
      proposal: id,
      vault: PAYROLL,
      root: fromHex(tree.root),
      payees: tree.payees,
      from: OPENS,
      until: CLOSES,
      salt: c.salt,
      details: fromHex(payments[i]!.details),
      nonce: fromHex(payments[i]!.nonce),
      ...sumArgsOf(tree, i)
    });
    /* RED WHEN: a raise by one of five seats pays at a threshold of two before a second seat approves. */
    expect(sim.approvalsFor(id)).toBe(1n);
    await expect(sim.as(carrying(sim, A!, c)).recordPaymentFromVault(claim(0))).rejects.toThrow(
      /not enough approvals/u
    );
    await sim.as(carrying(sim, B!, c)).approve(id);
    /* RED WHEN: two of five seats cannot carry a run at a threshold of two without the other three. */
    expect(sim.approvalsFor(id)).toBe(2n);
    for (const i of [0, 1, 2]) await sim.as(carrying(sim, i === 1 ? B! : A!, c)).recordPaymentFromVault(claim(i));
    /* RED WHEN the run stays open past its last payment, so it could be paid from again. */
    expect(sim.isOpen(id)).toBe(false);
    for (const i of [0, 1, 2]) {
      await expect(sim.as(carrying(sim, A!, c)).recordPaymentFromVault(claim(i))).rejects.toThrow(
        /there is no open proposal with that id/
      );
    }
  });

  it('at an account threshold of one, a run raised needing two approvals is paid only once a second of the five seats approves it', async () => {
    const sim = await AccountSimulator.liveAccount([A!, B!, C!, D!, E!], 1n);
    sim.at(NOW);
    await sim.adoptVault(PAYROLL, [A!]);
    const c = change(0n, 52);
    const tree = payoutTreeOf(payments);
    await sim.as(carrying(sim, A!, c)).proposeRun({
      root: fromHex(tree.root),
      payees: tree.payees,
      from: OPENS,
      until: CLOSES,
      vault: PAYROLL,
      required: 2n
    });
    const id = sim.proposalId(
      pureCircuits.runPayload(fromHex(tree.root), tree.payees, OPENS, CLOSES, 2n),
      c.salt,
      PAYROLL
    );
    const claim = (i: number) => ({
      proposal: id,
      vault: PAYROLL,
      root: fromHex(tree.root),
      payees: tree.payees,
      from: OPENS,
      until: CLOSES,
      required: 2n,
      salt: c.salt,
      details: fromHex(payments[i]!.details),
      nonce: fromHex(payments[i]!.nonce),
      ...sumArgsOf(tree, i)
    });
    expect(sim.approvalsFor(id)).toBe(1n);
    /* RED WHEN: a run raised needing two approvals pays on its raiser's alone because the account's threshold is one. */
    await expect(sim.as(carrying(sim, A!, c)).recordPaymentFromVault(claim(0))).rejects.toThrow(
      /not enough approvals/u
    );
    await sim.as(carrying(sim, B!, c)).approve(id);
    expect(sim.approvalsFor(id)).toBe(2n);
    for (const i of [0, 1, 2]) await sim.as(carrying(sim, A!, c)).recordPaymentFromVault(claim(i));
  });
});
