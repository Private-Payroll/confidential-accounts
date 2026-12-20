/**
 * Raising a proposal counts as its raiser's approval, once, when the raiser may approve it; the
 * words a raiser is shown say which.
 */
import { describe, expect, it } from 'vitest';

import { notEnoughApprovalsYet } from '../../packages/web-shared/src/proposal-approved-on-device.js';
import { fromHex, toHex } from '../../src/core/crypto.js';
import { describeApprovals, isApproved, proposerReminder, stillNeeded } from '../../src/midnight/approvals.js';
import { pureCircuits } from '../managed/contract/index.js';
import { AccountSimulator, type Change, change, payoutTreeOf, privateStateFor } from './simulator.js';

const A = privateStateFor(1);
const B = privateStateFor(2);
const PAYROLL = new Uint8Array(32).fill(0xa1);
const carrying = (sim: AccountSimulator, d: ReturnType<typeof privateStateFor>, c: Change) => sim.applying(d, c);
const nullifiers = (sim: AccountSimulator, id: Uint8Array): string[] =>
  sim.ledger.approvals.member(id) ? [...sim.ledger.approvals.lookup(id)].map((n) => toHex(n)) : [];

describe("a raise counts as its raiser's approval", () => {
  it("THE CHAIN AGREES: raising a run or a governance proposal counts its raiser's approval, once", async () => {
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    const c: Change = change(0n, 91);
    const tree = payoutTreeOf([
      { details: toHex(new Uint8Array(32).fill(3)), nonce: toHex(new Uint8Array(32).fill(4)) }
    ]);
    const from = 1_799_996_400n;
    const until = 1_800_003_600n;

    await sim.as(carrying(sim, A, c)).proposeRun({
      root: fromHex(tree.root),
      payees: tree.payees,
      from,
      until,
      vault: PAYROLL
    });
    const id = sim.proposalId(
      pureCircuits.runPayload(fromHex(tree.root), tree.payees, from, until, 0n),
      c.salt,
      PAYROLL
    );
    /* RED WHEN `propose` writes a count of nought for a raiser who may approve. */
    expect(sim.approvalsFor(id)).toBe(1n);
    /* RED WHEN the raise counts its raiser without burning the raiser's approval: A could then approve again. */
    expect(nullifiers(sim, id)).toHaveLength(1);
    await expect(sim.as(carrying(sim, A, c)).approve(id)).rejects.toThrow(/you have already approved this proposal/);
    expect(sim.approvalsFor(id)).toBe(1n);
    await sim.as(carrying(sim, B, c)).approve(id);
    expect(sim.approvalsFor(id)).toBe(2n);

    const g = change(0n, 92);
    const payload = new Uint8Array(32).fill(5);
    await sim.as(carrying(sim, B, g)).propose(payload);
    expect(sim.approvalsFor(sim.proposalId(payload, g.salt))).toBe(1n);
  });

  it("A SEAT'S APPROVAL MARKER IS READ FROM THE CHAIN: the account's own derivation, over this account, finds it and nobody else's", async () => {
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    const g = change(0n, 96);
    const payload = new Uint8Array(32).fill(6);
    const markerOf = (who: typeof A, id: Uint8Array) =>
      toHex(pureCircuits.approvalNullifierOf(who.secretKey, sim.selfBytes(), id));
    await sim.as(carrying(sim, A, g)).propose(payload);
    const id = sim.proposalId(payload, g.salt);
    /* RED WHEN the marker a device computes is not the one the raise writes: a raiser would be told to approve again. */
    expect(nullifiers(sim, id)).toContain(markerOf(A, id));
    /* RED WHEN the marker is not tied to the seat: B would read A's approval as its own and never approve. */
    expect(nullifiers(sim, id)).not.toContain(markerOf(B, id));
    await sim.as(carrying(sim, B, g)).approve(id);
    /* RED WHEN the marker a device computes is not the one `approve` writes. */
    expect(nullifiers(sim, id)).toContain(markerOf(B, id));
    /* RED WHEN the marker is not tied to the account: the same seat's approval elsewhere would read as approved here. */
    expect(nullifiers(sim, id)).not.toContain(
      toHex(pureCircuits.approvalNullifierOf(B.secretKey, new Uint8Array(32).fill(7), id))
    );
  });

  it('AT A THRESHOLD OF ONE A RAISE IS CARRIED OUT WITH NO APPROVE', async () => {
    const sim = await AccountSimulator.liveAccount([A], 1n);
    const c = change(0n, 93);
    const payload = pureCircuits.adoptVaultPayload(PAYROLL);
    await sim.as(carrying(sim, A, c)).propose(payload);
    const id = sim.proposalId(payload, c.salt);
    /* RED WHEN a governance raise is not counted: the adoption is then one approval short. */
    await sim.as(carrying(sim, A, c)).adopt(PAYROLL, id);
    expect(sim.adopted(PAYROLL)).toBe(true);
  });

  it('AT A THRESHOLD OF TWO THE RAISE ALONE IS SHORT, AND ONE MORE SIGNER CARRIES IT', async () => {
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    const c = change(0n, 94);
    const payload = pureCircuits.adoptVaultPayload(PAYROLL);
    await sim.as(carrying(sim, A, c)).propose(payload);
    const id = sim.proposalId(payload, c.salt);
    const short = await sim
      .as(carrying(sim, A, c))
      .adopt(PAYROLL, id)
      .then(
        () => undefined,
        (e: unknown) => e
      );
    /* RED WHEN: the device no longer knows the contract's refusal for want of approvals, under whatever wraps it. */
    expect(notEnoughApprovalsYet(new Error('the call was not built', { cause: short }))).toBe(true);
    /* RED WHEN: the device reads the words on any error as that refusal, though no contract said them. */
    expect(notEnoughApprovalsYet(new Error(short instanceof Error ? short.message : 'no refusal'))).toBe(false);
    await sim.as(carrying(sim, B, c)).approve(id);
    await sim.as(carrying(sim, A, c)).adopt(PAYROLL, id);
    expect(sim.adopted(PAYROLL)).toBe(true);
  });

  it('A WITHDRAWN PROPOSAL WITH A FIXED SALT IS RAISED AGAIN BY ITS RAISER, COUNTING THEM ONCE MORE AND NO EARLIER APPROVAL', async () => {
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    const c = change(0n, 95);
    const payload = pureCircuits.adoptVaultPayload(PAYROLL);
    const id = sim.proposalId(payload, c.salt);
    await sim.as(carrying(sim, A, c)).propose(payload);
    await sim.as(carrying(sim, B, c)).approve(id);
    await sim.as(carrying(sim, A, c)).cancel(id);
    expect(sim.isOpen(id)).toBe(false);
    /* RED WHEN the withdrawal leaves the proposal's approvals behind: B's earlier approval would still count. */
    expect(sim.ledger.approvals.member(id)).toBe(false);
    await sim.as(carrying(sim, A, c)).propose(payload);
    expect(sim.isOpen(id)).toBe(true);
    expect(sim.approvalsFor(id)).toBe(1n);
    await expect(sim.as(carrying(sim, A, c)).adopt(PAYROLL, id)).rejects.toThrow(/not enough approvals yet/);
    /* RED WHEN B's approval of the withdrawn raise still stands against the new one. */
    await sim.as(carrying(sim, B, c)).approve(id);
    await sim.as(carrying(sim, A, c)).adopt(PAYROLL, id);
    expect(sim.adopted(PAYROLL)).toBe(true);
  });

  it('never renders a count without its threshold', () => {
    expect(describeApprovals({ approvals: 0, threshold: 3 })).toBe('0 of 3 — 3 more approvals needed');
    expect(describeApprovals({ approvals: 2, threshold: 3 })).toBe('2 of 3 — 1 more approval needed');
    expect(describeApprovals({ approvals: 3, threshold: 3 })).toBe('approved — 3 of 3');
  });

  it('tells a raiser, in words, whether their approval was counted', () => {
    expect(proposerReminder({ approvals: 1, threshold: 3 })).toBe(
      'Raised, and your approval is counted. 1 of 3 — 2 more approvals needed.'
    );
    expect(proposerReminder({ approvals: 0, threshold: 3 })).toBe(
      'Raised, and not yet approved: your seat may not approve here. 0 of 3 — 3 more approvals needed.'
    );
  });

  it('answers the only question that matters, and never a negative shortfall', () => {
    expect(isApproved({ approvals: 3, threshold: 3 })).toBe(true);
    expect(isApproved({ approvals: 2, threshold: 3 })).toBe(false);
    expect(stillNeeded({ approvals: 5, threshold: 3 })).toBe(0);
  });

  it('refuses a threshold of zero, which would authorise anything', () => {
    expect(() => describeApprovals({ approvals: 0, threshold: 0 })).toThrow(/authorise anything/i);
  });
});
