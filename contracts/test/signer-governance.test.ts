/** Seating and removing signers on the real compiled account, in process: one compromised signer cannot seat signers
 * alone, an approval cannot link two accounts, and a removal clears only the slot it names. Each test states the attack. */
import { describe, expect, it } from 'vitest';

import { pureCircuits } from '../managed/contract/index.js';
import {
  AccountSimulator,
  type Change,
  change,
  invitedAddressFor,
  invitePayloadFor,
  privateStateFor,
  removalPayloadFor,
  ZERO_32
} from './simulator.js';

const A = privateStateFor(1);
const B = privateStateFor(2);
const C = privateStateFor(3);

/** One signer's device. */
type Device = ReturnType<typeof privateStateFor>;

const payload = (n: number) => new Uint8Array(32).fill(n);

/** The change a governance proposal carries: it moves no money, but its salt is part of the proposal's id, so the
 * device that raises it and the one that carries it out must both hold the salt. */
const govChange = (seed: number): Change => change(0n, seed);

/** A device carrying `c`'s salt, which is what a governance circuit checks. */
const carrying = (sim: AccountSimulator, d: Device, c: Change) => sim.applying(d, c);

/** Opens a proposal over `p` and answers the id the chain files it under. */
const proposeGov = async (sim: AccountSimulator, d: Device, c: Change, p: Uint8Array): Promise<Uint8Array> => {
  await sim.as(carrying(sim, d, c)).propose(p);
  return sim.proposalId(p, c.salt);
};

/** A deployed account at its threshold, reached as the chain requires: each invitation raised, approved and taken
 * with `seatInvited`, then `setThreshold`. */
const liveAccount = async (threshold = 2n) => AccountSimulator.liveAccount([A, B], threshold);

describe('a signer is seated only by an approved invitation the invitee takes', () => {
  it('there is no unapproved seating, from the first seat onward', async () => {
    /* Founded at one seat and one approval, no seat is ever taken without an approved invitation behind it. */
    const sim = await AccountSimulator.create(A);
    expect(sim.ledger.signerLeaves.size()).toBe(1n);
    expect(sim.ledger.threshold).toBe(1n);

    await expect(sim.seatInvited(ZERO_32, sim.invited(B, govChange(40)))).rejects.toThrow(
      /does not invite this wallet/i
    );
    expect(sim.ledger.signerLeaves.size()).toBe(1n);

    await sim.seatSigner(B, [A], 201);
    expect(sim.ledger.signerLeaves.size()).toBe(2n);
    await expect(sim.seatInvited(ZERO_32, sim.invited(C, govChange(40)))).rejects.toThrow(
      /does not invite this wallet/i
    );
    expect(sim.ledger.signerLeaves.size()).toBe(2n);
  });

  it('an approved invitation is taken by the invitee, and only once', async () => {
    const sim = await liveAccount();

    // A raises the invitation and B approves it. The proposal commits to the
    // invitee's address and rights, which binds the approvals to this seat.
    const seat = govChange(41);
    const id = await proposeGov(sim, A, seat, invitePayloadFor(C));
    await sim.as(B).approve(id);
    expect(sim.approvalsFor(id)).toBe(2n);

    await sim.seatInvited(id, sim.invited(C, seat));

    expect(sim.ledger.signerLeaves.size()).toBe(3n);
    expect(sim.ledger.signers.findPathForLeaf(sim.leafOf(C))).toBeTruthy();
    // Consumed, so one approved invitation cannot seat a second leaf.
    expect(sim.isOpen(id)).toBe(false);
    expect(sim.approvalsFor(id)).toBe(-1n);
    const another = { ...privateStateFor(98), invite: invitedAddressFor(C), proposalSalt: seat.salt };
    await expect(sim.seatInvited(id, another)).rejects.toThrow(/no open proposal with that id/i);
  });

  it('one approval short is refused', async () => {
    const sim = await liveAccount();
    const seat = govChange(42);

    const id = await proposeGov(sim, A, seat, invitePayloadFor(C));

    await expect(sim.seatInvited(id, sim.invited(C, seat))).rejects.toThrow(/not enough approvals/);
    expect(sim.ledger.signerLeaves.size()).toBe(2n);
  });

  it('a fully approved PAYROLL proposal does not authorise seating anyone', async () => {
    // Without the invitation's own domain, any proposal the signers approved
    // would seat whoever named it — approve a salary run, get a new signer.
    const sim = await liveAccount();
    const spend = govChange(43);

    const id = await proposeGov(sim, A, spend, payload(9));
    await sim.as(B).approve(id);
    expect(sim.approvalsFor(id)).toBe(2n);

    await expect(sim.seatInvited(id, sim.invited(C, spend))).rejects.toThrow(/does not invite this wallet/);
    expect(sim.ledger.signerLeaves.size()).toBe(2n);
  });

  it('an approved invitation of C cannot be taken by a different wallet', async () => {
    const sim = await liveAccount();
    const impostor = privateStateFor(99);
    const seat = govChange(44);

    const id = await proposeGov(sim, A, seat, invitePayloadFor(C));
    await sim.as(B).approve(id);

    await expect(sim.seatInvited(id, sim.invited(impostor, seat))).rejects.toThrow(/does not invite this wallet/);
    expect(sim.ledger.signerLeaves.size()).toBe(2n);
  });
});

/** The nullifiers one proposal holds, as they appear on chain. */
const nullifiersOf = (sim: AccountSimulator, id: Uint8Array): string[] =>
  sim.ledger.approvals.member(id)
    ? [...sim.ledger.approvals.lookup(id)].map((n) => Buffer.from(n).toString('hex'))
    : [];

describe('the same signer approving the same proposal on two accounts', () => {
  /** The nullifier ONE approval added to its proposal, apart from the raiser's. */
  const nullifierAdded = async (sim: AccountSimulator, id: Uint8Array, act: () => Promise<unknown>) => {
    const before = new Set(nullifiersOf(sim, id));
    await act();
    const added = nullifiersOf(sim, id).filter((n) => !before.has(n));
    expect(added).toHaveLength(1);
    return added[0]!;
  };

  it('emits unrelated nullifiers, so the accounts cannot be linked', async () => {
    // Two accounts, one person with one secret key, one proposal: a company with a payroll and a treasury account.
    const payrollAccount = await liveAccount();
    const treasury = await liveAccount();

    const p = payload(4);
    const c = govChange(51);
    const onPayroll = await proposeGov(payrollAccount, A, c, p);
    const onTreasury = await proposeGov(treasury, A, c, p);

    /* Both accounts hold the same proposal id (`proposalIdOf(payload, vault, salt)` names no account), so the nullifiers differ
     * for one reason only: the account's own address bound into them. */
    expect(onPayroll).toEqual(onTreasury);

    const one = await nullifierAdded(payrollAccount, onPayroll, () => payrollAccount.as(B).approve(onPayroll));
    const two = await nullifierAdded(treasury, onTreasury, () => treasury.as(B).approve(onTreasury));
    expect(one).toBeTruthy();
    expect(two).toBeTruthy();

    // RED WHEN: the nullifiers are equal, so anyone reading the chain can link the signer's approvals across accounts.
    expect(one).not.toBe(two);
  });

  it('still stops the same signer approving the same proposal twice', async () => {
    // The fix must not weaken what the nullifier was for.
    const sim = await liveAccount();
    const id = await proposeGov(sim, A, govChange(52), payload(5));
    await sim.as(B).approve(id);
    /* RED WHEN `approve` stops refusing a nullifier already in `approvals`: B's second approval then counts. */
    await expect(sim.as(B).approve(id)).rejects.toThrow(/already approved/);
    expect(sim.approvalsFor(id)).toBe(2n);
  });

  it('still lets the same signer approve a LATER proposal', async () => {
    /* A nullifier binds to the proposal id and cancelling burns nothing, so a signer is not spent by having approved once. */
    const sim = await liveAccount();
    const one = await proposeGov(sim, A, govChange(53), payload(6));
    await sim.as(B).approve(one);
    await sim.as(A).cancel(one);

    const two = await proposeGov(sim, A, govChange(54), payload(7));
    await expect(sim.as(B).approve(two)).resolves.not.toThrow();
    expect(sim.approvalsFor(two)).toBe(2n);
  });
});

describe('the same signer cannot be added twice', () => {
  /* Carrying out a proposal closes it, but two different approved invitations could seat the same leaf: the leaf-new
   * guard in `seatInvited` refuses the second. */

  it('THE ACCOUNT-KILLER: two people cannot fill a signer set', async () => {
    /* A duplicate seat would hold one person in two tree slots while `signerLeaves` holds them once, so a removal could
     * clear one slot and leave them approving from the other. A duplicate appends, so C landing in slot 2, not 3, shows it. */
    /* A second, independently approved invitation of B reaches the leaf-new guard with `closeProposal` having no say. */
    const sim = await AccountSimulator.create(A);
    await sim.seatSigner(B, [A], 210);
    expect(sim.ledger.signerLeaves.size()).toBe(2n);

    const dup = govChange(211);
    const dupId = await proposeGov(sim, A, dup, invitePayloadFor(B));
    await expect(sim.seatInvited(dupId, sim.invited(B, dup))).rejects.toThrow();

    // The account is unharmed and still rescuable by adding a third PERSON.
    expect(sim.ledger.signerLeaves.size()).toBe(2n);
    await sim.seatSigner(C, [A, B], 212);
    expect(sim.ledger.signerLeaves.size()).toBe(3n);

    /* RED WHEN: the leaf-new guard is removed, so a seated duplicate takes slot 2 and puts C in slot 3. */
    expect([sim.slotOf(A), sim.slotOf(B), sim.slotOf(C)]).toEqual([0n, 1n, 2n]);
    expect(sim.vacatedSlots()).toEqual([]);
  });

  it('refuses a second invitation that would seat a leaf already seated', async () => {
    const sim = await AccountSimulator.liveAccount([A, B], 2n);

    const seat = govChange(61);
    const id = await proposeGov(sim, A, seat, invitePayloadFor(B));
    await sim.as(B).approve(id);

    /* RED WHEN: seatInvited stops refusing a leaf that is already seated. */
    await expect(sim.seatInvited(id, sim.invited(B, seat))).rejects.toThrow(/already on this account/);
  });

  it('still lets a genuinely new signer in', async () => {
    // The fix must not break the thing it guards.
    const sim = await AccountSimulator.liveAccount([A, B], 2n);

    const seat = govChange(62);
    const id = await proposeGov(sim, A, seat, invitePayloadFor(C));
    await sim.as(B).approve(id);

    await expect(sim.seatInvited(id, sim.invited(C, seat))).resolves.not.toThrow();
    expect(sim.ledger.signerLeaves.size()).toBe(3n);
  });
});

describe('what the contract does when a signer is removed off chain', () => {
  /* What dropping a signer off chain does not do: every circuit proves a path into `signers`, an append-only tree whose
   * root check accepts any historic root, so a signer dropped off chain keeps every power they had. */

  /* A live 2-of-2 account. Both devices share the view seed the asset blinding comes from, so they compute the same
   * asset key; no balance is seeded, since none of these tests spends. */
  const FA = privateStateFor(1);
  const FB = privateStateFor(2);

  /** B is the one the product will show as removed. */
  const removedSignerAccount = async () => {
    const sim = await AccountSimulator.liveAccount([FA, FB], 2n);
    expect(sim.ledger.signerLeaves.size()).toBe(2n);
    return sim;
  };

  it('a removed signer can still approve, and their approval still counts', async () => {
    const sim = await removedSignerAccount();
    const id = await proposeGov(sim, FA, govChange(71), invitePayloadFor(C));
    expect(sim.approvalsFor(id)).toBe(1n);

    // B, dropped off chain and holding an invalidated viewing key, still approves, and it counts towards the threshold.
    await expect(sim.as(FB).approve(id)).resolves.not.toThrow();
    expect(sim.approvalsFor(id)).toBe(2n);
  });

  it('an approval publishes nothing that identifies which signer made it', async () => {
    /* No action discloses the acting signer's leaf: a `revoked` set checked in `requireSigner()` would publish the
     * caller's leaf on every call and link every approval to its approver. */
    const sim = await removedSignerAccount();
    const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
    const leaves = [hex(sim.leafOf(FA)), hex(sim.leafOf(FB))];
    const keys = [hex(sim.publicKeyOf(FA)), hex(sim.publicKeyOf(FB))];

    /* Counted before and after: `signerLeaves` already holds every leaf in public, so what must not happen is an action
     * adding an occurrence. */
    const publicState = () =>
      JSON.stringify(sim.ledger, (_k, v) => (v instanceof Uint8Array ? hex(v) : typeof v === 'bigint' ? String(v) : v));
    const occurrences = (haystack: string, needle: string) => haystack.split(needle).length - 1;

    const id = await proposeGov(sim, FA, govChange(72), payload(3));
    const before = publicState();
    const nullifiersBefore = nullifiersOf(sim, id);

    await sim.as(FB).approve(id);
    const after = publicState();

    for (const identifying of [...leaves, ...keys]) {
      expect(occurrences(after, identifying)).toBe(occurrences(before, identifying));
    }

    // And the nullifier the approval did publish is none of those things.
    const publishedBefore = new Set(nullifiersBefore);
    const published = nullifiersOf(sim, id).filter((n) => !publishedBefore.has(n));
    expect(published).toHaveLength(1);
    for (const identifying of [...leaves, ...keys]) {
      expect(published).not.toContain(identifying);
    }
  });

  it('and that is exactly what a removal on the chain fixes: the account has a circuit for it', async () => {
    /* That is a signer dropped off chain only; `removeSignerAndSetThreshold` is what makes dropping one mean something. */
    const sim = await removedSignerAccount();
    expect(Object.keys(sim.contract.impureCircuits)).toContain('removeSignerAndSetThreshold');
  });
});

describe("slotOf: reading a signer's slot back out of their membership path", () => {
  /* `slotOf` reads a signer's slot from the left/right flags of their path; a wrong bit order or polarity would clear
   * someone else's slot, so it is pinned against the runtime's own `pathForLeaf` indexing. */
  const A2 = privateStateFor(1);

  /** A membership path holding only the left/right flags, the one thing `slotOf` reads: it checks the arithmetic at
   * indices a real account would never reach, not the convention. */
  const syntheticPath = (index: bigint) => ({
    leaf: new Uint8Array(32),
    path: Array.from({ length: 10 }, (_, level) => ({
      sibling: { field: 0n },
      goes_left: ((index >> BigInt(level)) & 1n) === 0n
    }))
  });

  it('reads a slot number out of the path flags, at every bit of the depth', () => {
    /* Every power of two, so a transposed or reversed bit shows, plus 1023 (every flag set) and 0 (none). */
    for (const i of [0n, 1n, 2n, 3n, 4n, 8n, 16n, 32n, 64n, 128n, 256n, 512n, 513n, 1023n]) {
      expect(pureCircuits.slotOf(syntheticPath(i))).toBe(i);
    }
  });

  it('AND AGREES WITH THE RUNTIME on the slots a real account actually uses', async () => {
    /* The convention, against the runtime's own append order: if `goes_left` meant the opposite, the test above would pass
     * and this one would not. The tree is sparse, so only written slots have paths. */
    const sim = await AccountSimulator.create(A2);
    const people = [privateStateFor(2), privateStateFor(3), privateStateFor(4)];
    expect(sim.slotOf(A2)).toBe(0n);
    /* Seated through approved invitations; the APPEND ORDER is what this test
     * reads and it is unchanged by how the seating is authorised. */
    const seated = [A2];
    for (const [i, p] of people.entries()) {
      await sim.seatSigner(p, [...seated], 220 + i);
      seated.push(p);
      expect(sim.slotOf(p)).toBe(BigInt(i + 1));
    }
  });
});

describe('removing a signer by clearing one slot', () => {
  const FA = privateStateFor(1);
  const FB = privateStateFor(2);
  const FC = privateStateFor(3);
  const FD = privateStateFor(4);
  const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

  /** A live 2-of-3, which is the smallest account that can lose somebody. */
  const threeSigners = async () => {
    const sim = await AccountSimulator.liveAccount([FA, FB], 2n);
    const seat = govChange(81);
    const id = await proposeGov(sim, FA, seat, invitePayloadFor(FC));
    await sim.as(FB).approve(id);
    await sim.seatInvited(id, sim.invited(FC, seat));
    expect(sim.ledger.signerLeaves.size()).toBe(3n);
    return sim;
  };

  /** Gets a removal approved: the proposal's id, and the change whose salt the removing device must carry. */
  const removalApproved = async (sim: AccountSimulator, leaf: Uint8Array, seed = 82) => {
    const c = govChange(seed);
    const id = await proposeGov(sim, FA, c, removalPayloadFor(leaf));
    await sim.as(FB).approve(id);
    return { id, c };
  };

  it('a removed signer can no longer approve — what off-chain removal cannot do', async () => {
    const sim = await threeSigners();

    // C approves first, so a refusal afterwards cannot be "C never could".
    const probe = await proposeGov(sim, FA, govChange(83), payload(1));
    await expect(sim.as(FC).approve(probe)).resolves.not.toThrow();
    await sim.as(FA).cancel(probe);

    const leafC = sim.leafOf(FC);
    const { id, c } = await removalApproved(sim, leafC);
    await sim.as(carrying(sim, FA, c)).removeSigner(leafC, id);

    expect(sim.ledger.signerLeaves.size()).toBe(2n);

    // C can still compute their leaf, but it is not in the tree any more, and nothing on chain named which signer they were.
    const after = await proposeGov(sim, FA, govChange(84), payload(9));
    await expect(sim.as(FC).approve(after)).rejects.toThrow(/not a signer/);
  });

  it('NOBODY ELSE IS TOUCHED — the survivors keep their slots and their leaves', async () => {
    /* RED WHEN: a removal moves any survivor from the slot they held. */
    const sim = await threeSigners();
    const before = {
      a: { slot: sim.slotOf(FA), leaf: hex(sim.leafOf(FA)) },
      b: { slot: sim.slotOf(FB), leaf: hex(sim.leafOf(FB)) }
    };

    const leafC = sim.leafOf(FC);
    const { id, c } = await removalApproved(sim, leafC);
    await sim.as(carrying(sim, FA, c)).removeSigner(leafC, id);

    expect({ slot: sim.slotOf(FA), leaf: hex(sim.leafOf(FA)) }).toEqual(before.a);
    expect({ slot: sim.slotOf(FB), leaf: hex(sim.leafOf(FB)) }).toEqual(before.b);

    // And they can still act, without being re-added by hand.
    const later = await proposeGov(sim, FA, govChange(85), payload(4));
    await expect(sim.as(FB).approve(later)).resolves.not.toThrow();
    expect(sim.approvalsFor(later)).toBe(2n);
  });

  it('clears the RIGHT slot when the person leaving is not the last one seated', async () => {
    /* A slightly wrong `slotOf` would clear a neighbouring slot, which removing the last signer could hide: this removes
     * the middle one of four and checks both neighbours. */
    const sim = await AccountSimulator.liveAccount([FA, FB], 2n);
    for (const [i, d] of [FC, FD].entries()) {
      const seat = govChange(86 + i);
      const id = await proposeGov(sim, FA, seat, invitePayloadFor(d));
      await sim.as(FB).approve(id);
      await sim.seatInvited(id, sim.invited(d, seat));
    }
    expect(sim.ledger.signerLeaves.size()).toBe(4n);
    expect([sim.slotOf(FA), sim.slotOf(FB), sim.slotOf(FC), sim.slotOf(FD)]).toEqual([0n, 1n, 2n, 3n]);

    const leafC = sim.leafOf(FC);
    const { id, c } = await removalApproved(sim, leafC);
    await sim.as(carrying(sim, FA, c)).removeSigner(leafC, id);

    // Slot 2 is empty, and 0, 1 and 3 are exactly as they were.
    expect(sim.ledger.signers.findPathForLeaf(leafC)).toBeUndefined();
    expect([sim.slotOf(FA), sim.slotOf(FB), sim.slotOf(FD)]).toEqual([0n, 1n, 3n]);

    // D, seated AFTER the person removed, is the one a wrong derivation would
    // most plausibly have hit. They can still approve.
    const later = await proposeGov(sim, FA, govChange(88), payload(6));
    await expect(sim.as(FD).approve(later)).resolves.not.toThrow();
    await expect(sim.as(FC).approve(later)).rejects.toThrow(/not a signer/);
  });

  it('a vacated slot is REUSED, so the tree does not bound how many additions an account can make', async () => {
    /* Without reuse the tree would cap additions over an account's life, not signers held. Taking a vacated slot proves it
     * empty, the same proof a removal makes about its own. */
    const sim = await threeSigners();
    const vacated = sim.slotOf(FC);
    const leafC = sim.leafOf(FC);
    const { id, c } = await removalApproved(sim, leafC);
    await sim.as(carrying(sim, FA, c)).removeSigner(leafC, id);

    // The removal marks the slot vacant, which is what makes it findable: the sparse tree has no path to a blank slot.
    expect(sim.vacatedSlots()).toEqual([vacated]);

    const seat = govChange(89);
    const seatId = await proposeGov(sim, FA, seat, invitePayloadFor(FD));
    await sim.as(FB).approve(seatId);
    await sim.seatInvited(seatId, sim.invited(FD, seat), true);

    // The new signer took the slot the old one left, rather than a fresh one.
    expect(sim.slotOf(FD)).toBe(vacated);
    expect(sim.vacatedSlots()).toEqual([]);
    expect(sim.ledger.signerLeaves.size()).toBe(3n);

    const later = await proposeGov(sim, FA, govChange(90), payload(8));
    await expect(sim.as(FD).approve(later)).resolves.not.toThrow();
  });

  it('refuses a removal with no approved proposal behind it', async () => {
    const sim = await threeSigners();
    // `ZERO_32` names no proposal on any account, which is what "there is no
    // approved proposal behind this" looks like now the account can hold several.
    await expect(sim.as(FA).removeSigner(sim.leafOf(FC), ZERO_32)).rejects.toThrow(/no open proposal with that id/i);
  });

  it('refuses a removal one approval short', async () => {
    const sim = await threeSigners();
    const leafC = sim.leafOf(FC);
    const c = govChange(91);
    const id = await proposeGov(sim, FA, c, removalPayloadFor(leafC));
    await expect(sim.as(carrying(sim, FA, c)).removeSigner(leafC, id)).rejects.toThrow(/not enough approvals/);
  });

  it('refuses to remove somebody the signers did not approve removing', async () => {
    // The approved proposal names one leaf: swapping it at the last moment would remove someone else on the same approvals.
    const sim = await threeSigners();
    const { id, c } = await removalApproved(sim, sim.leafOf(FC));
    await expect(sim.as(carrying(sim, FA, c)).removeSigner(sim.leafOf(FB), id)).rejects.toThrow(/not for this removal/);
  });

  it('a fully approved PAYROLL proposal does not authorise a removal', async () => {
    const sim = await threeSigners();
    const spend = govChange(92);
    const id = await proposeGov(sim, FA, spend, payload(9));
    await sim.as(FB).approve(id);
    await expect(sim.as(carrying(sim, FA, spend)).removeSigner(sim.leafOf(FC), id)).rejects.toThrow(
      /not for this removal/
    );
  });

  it('refuses to remove somebody who is not on the account', async () => {
    const sim = await threeSigners();
    const stranger = privateStateFor(99);
    const leaf = sim.leafOf(stranger);
    const { id, c } = await removalApproved(sim, leaf);
    await expect(sim.as(carrying(sim, FA, c)).removeSigner(leaf, id)).rejects.toThrow();
  });

  it('refuses to strand the account below its own threshold', async () => {
    // Removing from a 2-of-2 leaves one signer against a threshold of two: the
    // account could never approve anything again.
    const sim = await AccountSimulator.liveAccount([FA, FB], 2n);
    const leafB = sim.leafOf(FB);
    const { id, c } = await removalApproved(sim, leafB);
    await expect(sim.as(carrying(sim, FA, c)).removeSigner(leafB, id)).rejects.toThrow(
      /fewer signers than the threshold/
    );
  });

  it('AND THEREFORE a removal never leaves the account below its threshold or seating without approvals', async () => {
    /* Seats below the threshold would leave an account that can never approve again: the removal floor refuses it, and
     * nobody is seated without an approved invitation either side of the attempt. */
    const sim = await AccountSimulator.liveAccount([FA, FB, FC], 3n);
    expect(sim.ledger.signerLeaves.size()).toBe(3n);

    // No unapproved seating, at any seat count: D cannot take a seat nobody approved.
    await expect(sim.seatInvited(ZERO_32, sim.invited(FD, govChange(92)))).rejects.toThrow(
      /does not invite this wallet/i
    );

    // At 3 of 3, A and B cannot reach the threshold to remove C, and even C's own approval would strand the account.
    const c = govChange(93);
    const id = await proposeGov(sim, FA, c, removalPayloadFor(sim.leafOf(FC)));
    await sim.as(FB).approve(id);
    await sim.as(FC).approve(id);
    await expect(sim.as(carrying(sim, FA, c)).removeSigner(sim.leafOf(FC), id)).rejects.toThrow(
      /fewer signers than the threshold/
    );
    expect(sim.ledger.signerLeaves.size()).toBe(3n);

    // And still nobody is seated without an approved invitation.
    await expect(sim.seatInvited(ZERO_32, sim.invited(FD, govChange(92)))).rejects.toThrow();
  });

  it('refuses to reuse a slot when nothing has been vacated', async () => {
    /* Asking for a vacated slot on an account that never lost anybody is refused, never placed somewhere else. */
    const sim = await threeSigners();
    const seat = govChange(96);
    const id = await proposeGov(sim, FA, seat, invitePayloadFor(FD));
    await sim.as(FB).approve(id);
    /* The device's own witness finds no vacated slot and stops before the circuit runs. */
    await expect(sim.seatInvited(id, sim.invited(FD, seat), true)).rejects.toThrow(
      /no slot on this account has been vacated/
    );
    /* RED WHEN: takeVacatedSlot stops checking that the slot it is given holds the vacancy marker. Every
     * slot is occupied, so the only path a device can offer leads to a signer's leaf. */
    await expect(sim.seatInvited(id, sim.dishonest(sim.invited(FD, seat), sim.pathFor(FC)), true)).rejects.toThrow(
      /that slot has not been vacated/
    );
    expect(sim.ledger.signerLeaves.size()).toBe(3n);
  });

  it('THE ONE THAT WOULD REMOVE THE WRONG PERSON: a path must be for the leaf it claims', async () => {
    /* A removal of C handed B's path must not clear B's slot: B, a real signer, proves membership with their own path and
     * offers it as the path of the leaf removed. Every other check passes. */
    const sim = await threeSigners();
    const leafC = sim.leafOf(FC);
    const blakesSlot = sim.slotOf(FB);
    const { id, c } = await removalApproved(sim, leafC);

    /* Every approver holds the proposal's salt, which travels in the sealed payload, so B can reach the check this exercises. */
    const liar = sim.dishonest(carrying(sim, FB, c), sim.pathFor(FB));
    await expect(sim.as(liar).removeSigner(leafC, id)).rejects.toThrow(/not for the leaf being removed/);

    // And B is untouched: still seated, still in the same slot, still able to act.
    expect(sim.slotOf(FB)).toBe(blakesSlot);
    expect(sim.ledger.signerLeaves.size()).toBe(3n);
  });

  it('THE ONE THAT WOULD SEAT SOMEBODY ON TOP OF A LIVE SIGNER: a reused slot must be vacant', async () => {
    /* An invitee handing over a live signer's path must not overwrite them: the path is genuine, so the root verifies, and
     * only the check that the slot holds the vacancy marker refuses it. */
    const sim = await threeSigners();
    const seat = govChange(97);
    const id = await proposeGov(sim, FA, seat, invitePayloadFor(FD));
    await sim.as(FB).approve(id);

    const liar = sim.dishonest(sim.invited(FD, seat), sim.pathFor(FB));
    await expect(sim.seatInvited(id, liar, true)).rejects.toThrow(/has not been vacated/);

    // B is still seated, in the same slot, with the same leaf.
    expect(sim.ledger.signerLeaves.size()).toBe(3n);
    expect(sim.slotOf(FB)).toBe(1n);
    expect(sim.ledger.signers.findPathForLeaf(sim.leafOf(FB))).toBeTruthy();
  });

  it("a reused slot is proved from this account's tree, not from a path that only claims the vacancy marker", async () => {
    /* A path whose leaf is the vacancy marker but whose position is a live signer's leads to a root this tree never had. */
    const sim = await threeSigners();
    const seat = govChange(98);
    const id = await proposeGov(sim, FA, seat, invitePayloadFor(FD));
    await sim.as(FB).approve(id);
    const forged = { ...sim.pathFor(FB), leaf: pureCircuits.vacantSlot() };

    /* RED WHEN: takeVacatedSlot stops checking the path's root against the signers' tree. */
    await expect(sim.seatInvited(id, sim.dishonest(sim.invited(FD, seat), forged), true)).rejects.toThrow(
      /that path is not from this tree/
    );
    expect(sim.ledger.signerLeaves.size()).toBe(3n);
    expect(sim.slotOf(FB)).toBe(1n);
  });

  it('a removal publishes nothing that identifies who performed it', async () => {
    /* A removal names the leaf removed, but never the signer doing the removing, as with an approval. */
    const sim = await threeSigners();
    const leafC = sim.leafOf(FC);
    const { id, c } = await removalApproved(sim, leafC);

    const publicState = () =>
      JSON.stringify(sim.ledger, (_k, v) => (v instanceof Uint8Array ? hex(v) : typeof v === 'bigint' ? String(v) : v));
    const occurrences = (h: string, n: string) => h.split(n).length - 1;
    const before = publicState();

    await sim.as(carrying(sim, FA, c)).removeSigner(leafC, id);
    const after = publicState();

    // A performed it. Nothing about A appeared that was not there already.
    for (const identifying of [hex(sim.leafOf(FA)), hex(sim.publicKeyOf(FA)), hex(sim.publicKeyOf(FB))]) {
      expect(occurrences(after, identifying)).toBe(occurrences(before, identifying));
    }
    // And no public key is on chain at all — only blinded leaves ever are.
    expect(after).not.toContain(hex(sim.publicKeyOf(FA)));
  });
});

describe('changing the threshold, against the compiled circuits', () => {
  /* The threshold is moved on chain by an approved proposal, as everything else is. */
  const TA = privateStateFor(1);
  const TB = privateStateFor(2);
  const TC = privateStateFor(3);
  const TD = privateStateFor(4);

  /** A live 2-of-3. */
  const threeSigners = async () => {
    const sim = await AccountSimulator.liveAccount([TA, TB], 2n);
    const seat = govChange(101);
    const id = await proposeGov(sim, TA, seat, invitePayloadFor(TC));
    await sim.as(TB).approve(id);
    await sim.seatInvited(id, sim.invited(TC, seat));
    expect(sim.ledger.threshold).toBe(2n);
    return sim;
  };

  /** Gets a threshold change approved: its id, and the change whose salt the device calling `setThreshold` carries. */
  const changeApproved = async (sim: AccountSimulator, to: bigint, who: Device[], seed = 102) => {
    const c = govChange(seed);
    const id = await proposeGov(sim, TA, c, pureCircuits.setThresholdPayload(to));
    for (const d of who.filter((a) => a !== TA)) await sim.as(d).approve(id);
    return { id, c };
  };

  it('raises the threshold, and the chain enforces the new one immediately', async () => {
    const sim = await threeSigners();
    const { id, c } = await changeApproved(sim, 3n, [TA, TB]);
    await sim.as(carrying(sim, TA, c)).setThreshold(3n, id);
    expect(sim.ledger.threshold).toBe(3n);

    // The very next proposal needs three, not two: the chain's own threshold moved, not only a copy of it.
    const next = await proposeGov(sim, TA, govChange(103), payload(1));
    await sim.as(TB).approve(next);
    /* Probed through `setThreshold`, which checks approvals before its payload, so the approval bar is what answers. */
    await expect(sim.as(TA).setThreshold(3n, next)).rejects.toThrow(/not enough approvals/);
    await sim.as(TC).approve(next);
    expect(sim.approvalsFor(next)).toBe(3n);
  });

  it('THE HOLE THIS FEATURE OPENS: the threshold may not exceed the signers', async () => {
    /* A threshold above the seats would leave an account that can never approve again, so it is refused and stays put. */
    const sim = await threeSigners();
    const { id, c } = await changeApproved(sim, 4n, [TA, TB]);
    await expect(sim.as(carrying(sim, TA, c)).setThreshold(4n, id)).rejects.toThrow(
      /cannot exceed the number of signers/
    );
    expect(sim.ledger.threshold).toBe(2n);

    /* The approved threshold proposal, still open, seats nobody: its payload is no invitation. Cancelled, it names nothing. */
    await expect(sim.seatInvited(id, sim.invited(TD, c))).rejects.toThrow(/does not invite this wallet/);
    await sim.as(TA).cancel(id);
    await expect(sim.seatInvited(ZERO_32, sim.invited(TD, c))).rejects.toThrow(/does not invite this wallet/i);
  });

  it('refuses a threshold of zero, which would be an account with no rule', async () => {
    const sim = await threeSigners();
    const { id, c } = await changeApproved(sim, 0n, [TA, TB]);
    await expect(sim.as(carrying(sim, TA, c)).setThreshold(0n, id)).rejects.toThrow(/at least one/);
    expect(sim.ledger.threshold).toBe(2n);
  });

  it('refuses a change with no approved proposal behind it', async () => {
    const sim = await threeSigners();
    await expect(sim.as(TA).setThreshold(3n, ZERO_32)).rejects.toThrow(/no open proposal with that id/i);
  });

  it('refuses a change one approval short', async () => {
    const sim = await threeSigners();
    const { id, c } = await changeApproved(sim, 3n, [TA]);
    await expect(sim.as(carrying(sim, TA, c)).setThreshold(3n, id)).rejects.toThrow(/not enough approvals/);
    expect(sim.ledger.threshold).toBe(2n);
  });

  it('a fully approved PAYROLL proposal does not authorise a threshold change', async () => {
    // The domain separator earning its place: an approval to pay must not be
    // spendable as an approval to change the rule that governs paying.
    const sim = await threeSigners();
    const spend = govChange(104);
    const id = await proposeGov(sim, TA, spend, payload(7));
    await sim.as(TB).approve(id);
    await expect(sim.as(carrying(sim, TA, spend)).setThreshold(3n, id)).rejects.toThrow(/not for this threshold/);
    expect(sim.ledger.threshold).toBe(2n);
  });

  it('an approved change to 3 cannot be swapped for a different number', async () => {
    const sim = await threeSigners();
    const { id, c } = await changeApproved(sim, 3n, [TA, TB]);
    await expect(sim.as(carrying(sim, TA, c)).setThreshold(1n, id)).rejects.toThrow(/not for this threshold/);
    expect(sim.ledger.threshold).toBe(2n);
  });

  it('consumes the proposal, so one approved change cannot be replayed', async () => {
    const sim = await threeSigners();
    const { id, c } = await changeApproved(sim, 3n, [TA, TB]);
    await sim.as(carrying(sim, TA, c)).setThreshold(3n, id);

    /* A proposal is consumed when both its map entries are gone, and the replay below is refused. */
    expect(sim.isOpen(id)).toBe(false);
    expect(sim.approvalsFor(id)).toBe(-1n);
    await expect(sim.as(carrying(sim, TA, c)).setThreshold(3n, id)).rejects.toThrow(/no open proposal with that id/i);
  });
});
