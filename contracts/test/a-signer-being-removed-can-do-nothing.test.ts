/** Every refusal the account adds so a signer being removed can do nothing against the company, run through the
 * compiled circuits: bars that never fall for what waits, withdrawals, removals voiding what came before, and more. */
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import { describe, expect, it } from 'vitest';

import { pureCircuits } from '../managed/contract/index.js';
import {
  A_RETIREMENT,
  AccountSimulator,
  type Change,
  change,
  COMPANY_LABEL,
  invitePayloadFor,
  payoutTreeOf,
  privateStateFor,
  removalPayloadFor,
  sumArgsOf
} from './simulator.js';

const A = privateStateFor(1);
const B = privateStateFor(2);
const C = privateStateFor(3);
const D = privateStateFor(4);
type Device = ReturnType<typeof privateStateFor>;

const bytes = (n: number) => new Uint8Array(32).fill(n);
const VAULT = bytes(0xa1);
const NOW = 1_800_000_000;
const OPENS = BigInt(NOW - 3_600);
const CLOSES = BigInt(NOW + 3_600);

const govChange = (seed: number): Change => change(0n, seed);
const carrying = (sim: AccountSimulator, d: Device, c: Change) => sim.applying(d, c);

const live = async (devices: Device[], threshold: bigint) => {
  const sim = await AccountSimulator.liveAccount(devices, threshold);
  sim.at(NOW);
  await sim.adoptVault(VAULT, devices.slice(0, Number(threshold)));
  return sim;
};

/** Raises a governance proposal from `by` and returns its id. */
const raise = async (sim: AccountSimulator, by: Device, c: Change, payload: Uint8Array) => {
  await sim.as(carrying(sim, by, c)).propose(payload);
  return sim.proposalId(payload, c.salt);
};

/** Raises a one-payee run on `VAULT` from `by`, and returns its id and a way to pay it. */
const raiseRun = async (sim: AccountSimulator, by: Device, c: Change, nonce: number) => {
  const tree = payoutTreeOf([{ details: toHex(bytes(0x10)), nonce: toHex(bytes(nonce)) }]);
  await sim.as(carrying(sim, by, c)).proposeRun({
    root: fromHex(tree.root),
    payees: tree.payees,
    from: OPENS,
    until: CLOSES,
    vault: VAULT
  });
  const id = sim.proposalId(pureCircuits.runPayload(fromHex(tree.root), tree.payees, OPENS, CLOSES, 0n), c.salt, VAULT);
  const pay = () =>
    sim.recordPaymentFromVault({
      proposal: id,
      vault: VAULT,
      root: fromHex(tree.root),
      payees: tree.payees,
      from: OPENS,
      until: CLOSES,
      salt: c.salt,
      details: bytes(0x10),
      nonce: bytes(nonce),
      ...sumArgsOf(tree, 0)
    });
  return { id, pay };
};

/** Removes `who` and sets the threshold to `to`, raised by `by` and approved by `approvers`. */
const removeAndSet = async (
  sim: AccountSimulator,
  who: Device,
  to: bigint,
  by: Device,
  approvers: Device[],
  seed: number
) => {
  const c = govChange(seed);
  const payload = pureCircuits.removeAndSetThresholdPayload(sim.leafOf(who), to, A_RETIREMENT);
  const id = await raise(sim, by, c, payload);
  for (const a of approvers.filter((d) => d !== by)) await sim.as(a).approve(id);
  await sim.as(carrying(sim, by, c)).removeSignerAndSetThreshold(sim.leafOf(who), to, id);
  return id;
};

describe('the account is born holding its label and a removal count of zero', () => {
  it('the constructor writes the label under its own key, and a removal count of zero', async () => {
    const sim = await AccountSimulator.create(A);
    /* RED WHEN: the constructor stops writing the label, or writes it under a key other than companyLabelKey(). */
    expect(toHex(sim.companyLabel())).toBe(toHex(COMPANY_LABEL));
    /* RED WHEN: the constructor stops writing the count entry (lookup throws), or starts it anywhere but zero. */
    expect(sim.removals()).toBe(0n);
  });

  it('refuses a company with no label', async () => {
    /* RED WHEN: the constructor's `companyLabel != default` assert is removed. */
    await expect(AccountSimulator.create(A, undefined, new Uint8Array(32))).rejects.toThrow(/a company needs a label/);
  });
});

describe('every proposal carries its hold from the moment it is raised', () => {
  it("a governance proposal holds the account threshold, the proposer's key and the removals so far; closing it removes the hold", async () => {
    const sim = await live([A, B], 2n);
    const c = govChange(11);
    const id = await raise(sim, A, c, pureCircuits.setThresholdPayload(1n));
    const hold = sim.holdOf(id)!;
    /* RED WHEN: propose writes no hold, or records a governance bar other than the account's threshold. */
    expect(hold.needed).toBe(2n);
    /* RED WHEN: propose stores anything but the proposer's withdraw key for this id. */
    expect(toHex(hold.withdrawKey)).toBe(
      toHex(pureCircuits.withdrawKeyOf(pureCircuits.withdrawSecretOf(A.secretKey, fromHex(sim.address), id)))
    );
    /* RED WHEN: propose records a removal count other than the account's. */
    expect(hold.removals).toBe(0n);

    await sim.as(B).approve(id);
    await sim.as(carrying(sim, A, c)).setThreshold(1n, id);
    /* RED WHEN: closeProposal stops removing the hold. */
    expect(sim.holdOf(id)).toBeUndefined();
  });

  it("a run holds its vault's threshold, not the account's", async () => {
    const sim = await live([A, B, C], 2n);
    const vc = govChange(12);
    const vid = await raise(sim, A, vc, pureCircuits.setVaultThresholdPayload(VAULT, 3n));
    for (const d of [B]) await sim.as(d).approve(vid);
    await sim.as(carrying(sim, A, vc)).setVaultThreshold(VAULT, 3n, vid);

    const run = await raiseRun(sim, A, govChange(13), 0x51);
    /* RED WHEN: a run's hold records the account's threshold instead of its vault's. */
    expect(sim.holdOf(run.id)!.needed).toBe(3n);
  });
});

describe('a proposal needs the higher of its bar when raised and the bar now', () => {
  it('a vault bar that falls does not release a run one signer approved', async () => {
    const sim = await live([A, B, C], 3n);
    const up = govChange(21);
    const vid = await raise(sim, A, up, pureCircuits.setVaultThresholdPayload(VAULT, 3n));
    for (const d of [B, C]) await sim.as(d).approve(vid);
    await sim.as(carrying(sim, A, up)).setVaultThreshold(VAULT, 3n, vid);

    const run = await raiseRun(sim, A, govChange(22), 0x52);

    const down = govChange(23);
    const lid = await raise(sim, A, down, pureCircuits.setVaultThresholdPayload(VAULT, 1n));
    for (const d of [B, C]) await sim.as(d).approve(lid);
    await sim.as(carrying(sim, A, down)).setVaultThreshold(VAULT, 1n, lid);
    expect(sim.ledger.thresholds.lookup(VAULT)).toBe(1n);

    /* RED WHEN: requireApprovedForVault compares against the vault's threshold now alone. */
    await expect(run.pay()).rejects.toThrow(/not enough approvals yet/);
  });

  it('R: a vault bar that rises applies to the run already waiting', async () => {
    const sim = await live([A, B], 1n);
    const run = await raiseRun(sim, A, govChange(24), 0x53);

    const up = govChange(25);
    const vid = await raise(sim, A, up, pureCircuits.setVaultThresholdPayload(VAULT, 2n));
    await sim.as(carrying(sim, A, up)).setVaultThreshold(VAULT, 2n, vid);

    /* RED WHEN: requireApprovedForVault compares against the hold's bar alone, ignoring a rise. */
    await expect(run.pay()).rejects.toThrow(/not enough approvals yet/);
    await sim.as(B).approve(run.id);
    await expect(run.pay()).resolves.toBeDefined();
  });

  it('a governance proposal raised at two is not carried out at one after the threshold falls', async () => {
    const sim = await live([A, B, C], 2n);
    const c = govChange(26);
    const seatD = await raise(sim, A, c, invitePayloadFor(D));
    await sim.raiseThreshold(1n, [A, B], 27);
    expect(sim.ledger.threshold).toBe(1n);
    /* RED WHEN: requireApproved compares against the account's threshold now alone. */
    await expect(sim.seatInvited(seatD, sim.invited(D, c))).rejects.toThrow(/not enough approvals yet/);
  });
});

describe('the bar a run is paid at is stated once, in the account, and a device reads it from the same circuits', () => {
  it("a vault with no threshold of its own takes the account's, and one with its own takes that", () => {
    /* RED WHEN: vaultBarOf reads a vault the account holds no threshold for as zero, or as the row it was not given. */
    expect(pureCircuits.vaultBarOf(false, 0n, 2n)).toBe(2n);
    expect(pureCircuits.vaultBarOf(false, 5n, 2n)).toBe(2n);
    /* RED WHEN: vaultBarOf ignores a vault's own threshold, lower or higher than the account's. */
    expect(pureCircuits.vaultBarOf(true, 1n, 2n)).toBe(1n);
    expect(pureCircuits.vaultBarOf(true, 3n, 2n)).toBe(3n);
  });

  it("a run needs the higher of its bar when raised and its vault's now, plus one for every signer removed since it was raised", () => {
    /* RED WHEN: runApprovalsNeeded drops the run's bar when raised: a vault bar that falls would release it. */
    expect(pureCircuits.runApprovalsNeeded(3n, 2n, 0n, 0n)).toBe(3n);
    /* RED WHEN: runApprovalsNeeded drops the vault's bar now: a vault bar that rises would not apply to a waiting run. */
    expect(pureCircuits.runApprovalsNeeded(2n, 3n, 0n, 0n)).toBe(3n);
    /* RED WHEN: runApprovalsNeeded stops adding the removals since the run was raised, or counts the removals before it. */
    expect(pureCircuits.runApprovalsNeeded(2n, 2n, 2n, 0n)).toBe(4n);
    expect(pureCircuits.runApprovalsNeeded(2n, 2n, 3n, 1n)).toBe(4n);
  });

  it('the bar the pure circuits give, from what the chain holds, is the bar the account pays at', async () => {
    const sim = await live([A, B, C, D], 2n);
    /* Raised while the vault has no bar of its own, so the run's own bar is the account's two. */
    const run = await raiseRun(sim, A, govChange(62), 0x58);
    const up = govChange(61);
    const vid = await raise(sim, A, up, pureCircuits.setVaultThresholdPayload(VAULT, 3n));
    for (const d of [B, C]) await sim.as(d).approve(vid);
    await sim.as(carrying(sim, A, up)).setVaultThreshold(VAULT, 3n, vid);
    /* D approves the run, then is removed: its approval may be among those given. */
    await sim.as(D).approve(run.id);
    await removeAndSet(sim, D, 2n, A, [A, B, C], 63);
    const hold = sim.holdOf(run.id)!;
    expect(hold.needed).toBe(2n);
    const hasRow = sim.ledger.thresholds.member(VAULT);
    const vaultBar = pureCircuits.vaultBarOf(
      hasRow,
      hasRow ? sim.ledger.thresholds.lookup(VAULT) : 0n,
      sim.ledger.threshold
    );
    const needed = pureCircuits.runApprovalsNeeded(hold.needed, vaultBar, sim.removals(), hold.removals);
    /* The vault's three, risen since the run was raised, and one for the signer removed since: only the vault's own row gives the three. */
    expect(needed).toBe(4n);
    for (const d of [B]) await sim.as(d).approve(run.id);
    expect(sim.approvalsFor(run.id)).toBe(needed - 1n);
    /* RED WHEN: requireApprovedForVault asks for fewer approvals than runApprovalsNeeded gives, or takes the account's threshold as the vault's bar. */
    await expect(run.pay()).rejects.toThrow(/not enough approvals yet/);
    await sim.as(C).approve(run.id);
    /* RED WHEN: requireApprovedForVault asks for more approvals than runApprovalsNeeded gives. */
    await expect(run.pay()).resolves.toBeDefined();
  });
});

describe('a governance proposal is withdrawn only by the signer who raised it', () => {
  it('the signer being removed cannot cancel their own removal, nor can another signer; its proposer can', async () => {
    const sim = await live([A, B, C], 2n);
    const c = govChange(31);
    const id = await raise(sim, A, c, pureCircuits.removeAndSetThresholdPayload(sim.leafOf(B), 2n, A_RETIREMENT));
    /* RED WHEN: cancel lets any signer withdraw a governance proposal (the withdraw-key assert removed). */
    await expect(sim.as(B).cancel(id)).rejects.toThrow(/only the signer who raised this proposal can withdraw it/);
    await expect(sim.as(C).cancel(id)).rejects.toThrow(/only the signer who raised this proposal can withdraw it/);
    expect(sim.isOpen(id)).toBe(true);

    await sim.as(A).cancel(id);
    expect(sim.isOpen(id)).toBe(false);
    expect(sim.holdOf(id)).toBeUndefined();
  });

  it('a run before its window may still be stopped by any signer', async () => {
    const sim = await live([A, B], 2n);
    const later = BigInt(NOW + 7_200);
    const c = govChange(32);
    const tree = payoutTreeOf([{ details: toHex(bytes(0x11)), nonce: toHex(bytes(0x54)) }]);
    await sim.as(carrying(sim, A, c)).proposeRun({
      root: fromHex(tree.root),
      payees: tree.payees,
      from: later,
      until: later + 3_600n,
      vault: VAULT
    });
    const id = sim.proposalId(
      pureCircuits.runPayload(fromHex(tree.root), tree.payees, later, later + 3_600n, 0n),
      c.salt,
      VAULT
    );
    /* RED WHEN: cancel applies the proposer-only rule to runs as well. */
    await sim.as(B).cancel(id);
    expect(sim.isOpen(id)).toBe(false);
    /* RED WHEN: closing a run keeps its hold or its state. */
    expect(sim.holdOf(id)).toBeUndefined();
    expect(sim.ledger.proposalState.member(id)).toBe(false);
  });
});

describe('a removal voids the governance proposals raised before it, and a run raised before it needs one more', () => {
  it("N1: a removed signer's governance proposal cannot be completed by one remaining approval", async () => {
    const sim = await live([A, B, C], 2n);
    const c = govChange(41);
    const seatD = await raise(sim, A, c, invitePayloadFor(D));

    await removeAndSet(sim, A, 2n, B, [B, C], 42);
    /* RED WHEN: a removal circuit stops counting the removal in `removals`. */
    expect(sim.removals()).toBe(1n);

    await sim.as(C).approve(seatD);
    expect(sim.approvalsFor(seatD)).toBe(2n);
    /* RED WHEN: requireApproved stops comparing the hold's removal count with the account's. */
    await expect(sim.seatInvited(seatD, sim.invited(D, c))).rejects.toThrow(
      /a signer has been removed or replaced since this was raised; raise it again/
    );

    /* The control: the same change raised after the removal passes with B and C. */
    const again = govChange(43);
    const fresh = await raise(sim, B, again, invitePayloadFor(D));
    await sim.as(C).approve(fresh);
    await sim.seatInvited(fresh, sim.invited(D, again));
    expect(sim.ledger.signerLeaves.member(sim.leafOf(D))).toBe(true);
  });

  it('N1, runs: a run raised before a removal needs one approval more than its bar', async () => {
    const sim = await live([A, B, C], 2n);
    const run = await raiseRun(sim, A, govChange(44), 0x55);
    await sim.as(B).approve(run.id);

    await removeAndSet(sim, A, 2n, B, [B, C], 45);
    /* RED WHEN: requireApprovedForVault stops adding one for a run raised under an earlier removal count. */
    await expect(run.pay()).rejects.toThrow(/not enough approvals yet/);

    await sim.as(C).approve(run.id);
    await expect(run.pay()).resolves.toBeDefined();
  });

  it('N1, two removals: a run raised before two removals needs two approvals more than its bar', async () => {
    const sim = await live([A, B, C, D], 2n);
    const run = await raiseRun(sim, A, govChange(49), 0x57);
    await sim.as(B).approve(run.id);

    await removeAndSet(sim, A, 2n, C, [C, D], 81);
    await removeAndSet(sim, B, 2n, C, [C, D], 82);
    expect(sim.removals()).toBe(2n);

    /* Both removed signers' approvals and one seated signer's: three, against a bar of two plus two. */
    await sim.as(C).approve(run.id);
    /* RED WHEN: requireApprovedForVault adds one however many removals there have been since the run was raised. */
    await expect(run.pay()).rejects.toThrow(/not enough approvals yet/);

    /* Every seated signer has approved: the two it takes at a bar of two, whatever the removed signers gave. */
    await sim.as(D).approve(run.id);
    await expect(run.pay()).resolves.toBeDefined();
  });

  it('a removal that keeps the threshold counts too', async () => {
    const sim = await live([A, B, C], 2n);
    const c = govChange(46);
    const id = await raise(sim, B, c, removalPayloadFor(sim.leafOf(A)));
    await sim.as(C).approve(id);
    await sim.as(carrying(sim, B, c)).removeSigner(sim.leafOf(A), id);
    /* RED WHEN: removeSignerAndSetThreshold stops counting the removal in `removals` for a removal naming 0. */
    expect(sim.removals()).toBe(1n);
  });

  it('at two of two, a run the leaving signer raised and approved alone is not paid after they leave', async () => {
    const sim = await live([A, B], 2n);
    const run = await raiseRun(sim, B, govChange(47), 0x56);

    await removeAndSet(sim, B, 1n, A, [A, B], 48);
    expect(sim.ledger.threshold).toBe(1n);
    /* RED WHEN: both the hold's bar and the removal's extra approval are dropped, so the fall to one ratifies B's lone approval. */
    await expect(run.pay()).rejects.toThrow(/not enough approvals yet/);
    await sim.as(A).approve(run.id);
    /* Two approvals, one of them the removed signer's, against a bar of two plus one: still refused.
     * RED WHEN: the hold's bar is dropped (the fall to one plus one would then be met). */
    await expect(run.pay()).rejects.toThrow(/not enough approvals yet/);
  });
});

describe('anyone may close inside its time what no approval can carry', () => {
  const STRANGER = privateStateFor(9);

  it('after a removal at as many signers as the bar, a fully approved run is closed by a stranger', async () => {
    const sim = await live([A, B, C], 3n);
    const run = await raiseRun(sim, A, govChange(91), 0x58);
    await sim.as(B).approve(run.id);
    await sim.as(C).approve(run.id);
    /* RED WHEN: a payable run inside its window can be closed. */
    await expect(sim.as(STRANGER).closeDeadProposal(run.id)).rejects.toThrow(/this run can still be paid/);

    await removeAndSet(sim, C, 2n, A, [A, B, C], 92);
    /* Three approvals against a bar of three plus one, and two signers left: no approval can save it. */
    await expect(run.pay()).rejects.toThrow(/not enough approvals yet/);
    /* RED WHEN: a run no approval can save waits for its window to close. */
    await sim.as(STRANGER).closeDeadProposal(run.id);
    expect(sim.isOpen(run.id)).toBe(false);
  });

  it('a run one more approval can save is not closed, however few signers remain', async () => {
    const sim = await live([A, B, C], 2n);
    const run = await raiseRun(sim, A, govChange(93), 0x59);
    await sim.as(B).approve(run.id);
    await removeAndSet(sim, A, 2n, B, [B, C], 94);
    /* Two seats and one removal against a bar of two plus one: C's approval still pays it.
     * RED WHEN: the closing test counts seats alone, not the approvals already given. */
    await expect(sim.as(STRANGER).closeDeadProposal(run.id)).rejects.toThrow(/this run can still be paid/);

    await sim.as(C).approve(run.id);
    await expect(run.pay()).resolves.toBeDefined();
  });

  it('a run is savable while the seats now held, with at most one given approval per removal, reach its bar', () => {
    /* RED WHEN: the closing test counts seats alone, or every approval a removed seat gave. */
    expect(pureCircuits.runSavable(2n, 2n, 2n, 1n, 0n)).toBe(true);
    expect(pureCircuits.runSavable(3n, 3n, 2n, 1n, 0n)).toBe(false);
    expect(pureCircuits.runSavable(3n, 3n, 3n, 1n, 1n)).toBe(true);
  });

  it('a governance proposal a removal voided is closed by a stranger before its deadline', async () => {
    const sim = await live([A, B, C], 2n);
    const seatD = await raise(sim, A, govChange(95), invitePayloadFor(D));
    /* RED WHEN: a governance proposal that can still be carried out is closed before its deadline. */
    await expect(sim.as(STRANGER).closeDeadProposal(seatD)).rejects.toThrow(/that change can still be carried out/);

    await removeAndSet(sim, B, 2n, A, [A, C], 96);
    /* RED WHEN: a proposal raised before a removal, which can never be carried out, stays open until its deadline. */
    await sim.as(STRANGER).closeDeadProposal(seatD);
    expect(sim.isOpen(seatD)).toBe(false);
  });
});

describe('removing a signer and setting the threshold is one proposal', () => {
  it('at two of two, one approval is refused; two remove B and set one, and B can then do nothing', async () => {
    const sim = await live([A, B], 2n);
    const c = govChange(51);
    const payload = pureCircuits.removeAndSetThresholdPayload(sim.leafOf(B), 1n, A_RETIREMENT);
    const id = await raise(sim, A, c, payload);
    /* RED WHEN: removeSignerAndSetThreshold skips requireApproved. */
    await expect(sim.as(carrying(sim, A, c)).removeSignerAndSetThreshold(sim.leafOf(B), 1n, id)).rejects.toThrow(
      /not enough approvals yet/
    );

    await sim.as(B).approve(id);
    await sim.as(carrying(sim, A, c)).removeSignerAndSetThreshold(sim.leafOf(B), 1n, id);
    expect(sim.ledger.threshold).toBe(1n);
    expect(sim.ledger.signerLeaves.member(sim.leafOf(B))).toBe(false);
    /* RED WHEN: the combined circuit stops closing its proposal. */
    expect(sim.isOpen(id)).toBe(false);
    expect(sim.holdOf(id)).toBeUndefined();
    await expect(sim.as(carrying(sim, B, govChange(52))).propose(bytes(9))).rejects.toThrow(
      /you are not a signer on this account/
    );
    /* RED WHEN the removed leaf, offered on a seated signer's path, still opens a seat. */
    const offering = sim.dishonest(carrying(sim, B, govChange(52)), { ...sim.pathFor(A), leaf: sim.leafOf(B) });
    await expect(sim.as(offering).propose(bytes(9))).rejects.toThrow(/(?<!you are )not a signer on this account/);
  });

  it('refuses a proposal for another removal or another threshold', async () => {
    const sim = await live([A, B, C], 2n);
    const c = govChange(53);
    const id = await raise(sim, A, c, pureCircuits.removeAndSetThresholdPayload(sim.leafOf(C), 2n, A_RETIREMENT));
    await sim.as(B).approve(id);
    /* RED WHEN: the id is no longer rebuilt from removeAndSetThresholdPayload(removedLeaf, newThreshold). */
    await expect(sim.as(carrying(sim, A, c)).removeSignerAndSetThreshold(sim.leafOf(C), 1n, id)).rejects.toThrow(
      /that proposal is not for this removal and threshold/
    );
    await expect(sim.as(carrying(sim, A, c)).removeSignerAndSetThreshold(sim.leafOf(B), 2n, id)).rejects.toThrow(
      /that proposal is not for this removal and threshold/
    );
    /* RED WHEN: the payload no longer binds the retirement, so a removal carries another retirement than the one approved. */
    await expect(
      sim.as(carrying(sim, A, c)).removeSignerAndSetThreshold(sim.leafOf(C), 2n, id, new Uint8Array(32).fill(0x7a))
    ).rejects.toThrow(/that proposal is not for this removal and threshold/);
    expect(sim.ledger.signerLeaves.member(sim.leafOf(C))).toBe(true);
  });

  it('records the digest of the retirement the carried removal names, under the leaf it removed', async () => {
    const sim = await live([A, B, C], 2n);
    const c = govChange(56);
    const retirement = new Uint8Array(32).fill(0x61);
    const id = await raise(sim, A, c, removalPayloadFor(sim.leafOf(C), retirement));
    await sim.as(B).approve(id);
    expect(sim.retirementOf(sim.leafOf(C))).toBeUndefined();
    await sim.as(carrying(sim, A, c)).removeSigner(sim.leafOf(C), id, retirement);
    /* RED WHEN: the removal stops writing its retirement's digest under `retiredSeatKeyOf(leaf)`, or writes another value. */
    expect(sim.retirementOf(sim.leafOf(C))).toEqual(retirement);
    expect(sim.retirementOf(sim.leafOf(B))).toBeUndefined();
  });

  it('refuses a threshold above the signers left', async () => {
    const sim = await live([A, B, C], 2n);
    const c = govChange(55);
    const id = await raise(sim, A, c, pureCircuits.removeAndSetThresholdPayload(sim.leafOf(C), 3n, A_RETIREMENT));
    await sim.as(B).approve(id);
    /* RED WHEN: the signers-left assert is removed from the removal, or checks the threshold before the new one is written. */
    await expect(sim.as(carrying(sim, A, c)).removeSignerAndSetThreshold(sim.leafOf(C), 3n, id)).rejects.toThrow(
      /fewer signers than the threshold/
    );
    expect(sim.ledger.signerLeaves.member(sim.leafOf(C))).toBe(true);
    expect(sim.ledger.threshold).toBe(2n);
  });

  it('a removal naming 0 removes the signer and keeps the threshold in force', async () => {
    const sim = await live([A, B, C], 2n);
    const c = govChange(54);
    const id = await raise(sim, A, c, removalPayloadFor(sim.leafOf(C)));
    await sim.as(B).approve(id);
    await sim.as(carrying(sim, A, c)).removeSignerAndSetThreshold(sim.leafOf(C), 0n, id);
    expect(sim.ledger.signerLeaves.member(sim.leafOf(C))).toBe(false);
    expect(sim.ledger.signerLeaves.size()).toBe(2n);
    /* RED WHEN: a removal naming 0 writes 0, or anything but the threshold in force, as the threshold. */
    expect(sim.ledger.threshold).toBe(2n);
    expect(sim.removals()).toBe(1n);
    expect(sim.isOpen(id)).toBe(false);
  });

  it('a removal naming 0 is refused when it would leave fewer signers than the threshold in force', async () => {
    const sim = await live([A, B], 2n);
    const c = govChange(59);
    const id = await raise(sim, A, c, removalPayloadFor(sim.leafOf(B)));
    await sim.as(B).approve(id);
    /* RED WHEN: a removal naming 0 is not held to the threshold in force: two of two would leave one signer at two. */
    await expect(sim.as(carrying(sim, A, c)).removeSignerAndSetThreshold(sim.leafOf(B), 0n, id)).rejects.toThrow(
      /fewer signers than the threshold/
    );
    expect(sim.ledger.signerLeaves.member(sim.leafOf(B))).toBe(true);
  });

  it('N4: a removal never removes the vacancy marker or a leaf that was never seated, whatever threshold it names', async () => {
    const sim = await live([A, B, C], 2n);
    await removeAndSet(sim, C, 2n, A, [A, B], 56);
    const vacant = pureCircuits.vacantSlot();
    for (const leaf of [vacant, sim.leafOf(D)]) {
      for (const [to, seed] of [
        [1n, 57],
        [0n, 58]
      ] as const) {
        const c = govChange(seed);
        const id = await raise(sim, A, c, pureCircuits.removeAndSetThresholdPayload(leaf, to, A_RETIREMENT));
        await sim.as(B).approve(id);
        /* RED WHEN: removeSignerAndSetThreshold's `signerLeaves.member(removedLeaf)` assert is removed. */
        await expect(sim.as(carrying(sim, A, c)).removeSignerAndSetThreshold(leaf, to, id)).rejects.toThrow(
          /that signer is not seated on this account/
        );
        await sim.as(A).cancel(id);
      }
    }
  });
});

describe('the combined removal takes out exactly the leaf it names', () => {
  /** Three signers at two, and an approved combined removal of C that keeps the threshold at two. */
  const approvedRemovalOfC = async () => {
    const sim = await live([A, B, C], 2n);
    const c = govChange(71);
    const id = await raise(sim, A, c, pureCircuits.removeAndSetThresholdPayload(sim.leafOf(C), 2n, A_RETIREMENT));
    await sim.as(B).approve(id);
    return { sim, c, id };
  };

  it('the combined removal cannot remove the wrong person: its path must be for the leaf it names', async () => {
    const { sim, c, id } = await approvedRemovalOfC();
    const bSlot = sim.slotOf(B);
    /* B proves membership with their own path and offers the same path as the one for C. */
    const liar = sim.dishonest(carrying(sim, B, c), sim.pathFor(B));
    /* RED WHEN: removeSignerAndSetThreshold's `path.leaf == removedLeaf` assert is removed. */
    await expect(sim.as(liar).removeSignerAndSetThreshold(sim.leafOf(C), 2n, id)).rejects.toThrow(
      /that path is not for the leaf being removed/
    );
    expect(sim.slotOf(B)).toBe(bSlot);
    expect(sim.ledger.signerLeaves.size()).toBe(3n);
  });

  it('the combined removal refuses a caller who is not a signer, even one holding the approved proposal', async () => {
    const { sim, c, id } = await approvedRemovalOfC();
    const E = privateStateFor(5);
    /* RED WHEN: removeSignerAndSetThreshold stops calling requireSigner(). */
    await expect(sim.as(carrying(sim, E, c)).removeSignerAndSetThreshold(sim.leafOf(C), 2n, id)).rejects.toThrow(
      /you are not a signer on this account/
    );
    const offering = sim.dishonest(carrying(sim, E, c), { ...sim.pathFor(A), leaf: sim.leafOf(E) });
    await expect(sim.as(offering).removeSignerAndSetThreshold(sim.leafOf(C), 2n, id)).rejects.toThrow(
      /(?<!you are )not a signer on this account/
    );
    expect(sim.ledger.signerLeaves.size()).toBe(3n);
  });

  it('the combined removal refuses a path from another tree', async () => {
    const { sim, c, id } = await approvedRemovalOfC();
    const real = sim.pathFor(C);
    const forged = {
      leaf: real.leaf,
      path: real.path.map((step, i) => (i === 0 ? { ...step, sibling: { field: step.sibling.field + 1n } } : step))
    };
    /* Pinned for C's leaf only, so A's own membership path is still the real one. */
    const withForgedPath = { ...carrying(sim, A, c), pinnedPath: forged, pinAnyLeaf: false };
    /* RED WHEN: removeSignerAndSetThreshold's `signers.checkRoot(...)` assert on the departing path is removed. */
    await expect(sim.as(withForgedPath).removeSignerAndSetThreshold(sim.leafOf(C), 2n, id)).rejects.toThrow(
      /that signer is not on this account/
    );
    expect(sim.ledger.signerLeaves.size()).toBe(3n);
  });

  it('the combined removal marks the slot vacant, so it is reused, and the seat count falls', async () => {
    const { sim, c, id } = await approvedRemovalOfC();
    const cSlot = sim.slotOf(C);
    await sim.as(carrying(sim, A, c)).removeSignerAndSetThreshold(sim.leafOf(C), 2n, id);
    expect(sim.ledger.signerLeaves.size()).toBe(2n);
    /* RED WHEN: the combined removal blanks the slot instead of writing the vacancy marker into it. */
    expect(sim.vacatedSlots()).toEqual([cSlot]);

    const seat = govChange(72);
    const seatD = await raise(sim, A, seat, invitePayloadFor(D));
    await sim.as(B).approve(seatD);
    await sim.seatInvited(seatD, sim.invited(D, seat), true);
    expect(sim.slotOf(D)).toBe(cSlot);
  });
});

describe('the company-wide marker never takes a vault threshold', () => {
  it('setVaultThreshold refuses companyWide()', async () => {
    const sim = await live([A, B], 2n);
    const c = govChange(61);
    const id = await raise(sim, A, c, pureCircuits.setVaultThresholdPayload(pureCircuits.companyWide(), 3n));
    await sim.as(B).approve(id);
    /* RED WHEN: setVaultThreshold's `vault != companyWide()` assert is removed. */
    await expect(sim.as(carrying(sim, A, c)).setVaultThreshold(pureCircuits.companyWide(), 3n, id)).rejects.toThrow(
      /the company-wide decision always takes the account's threshold/
    );
  });
});
