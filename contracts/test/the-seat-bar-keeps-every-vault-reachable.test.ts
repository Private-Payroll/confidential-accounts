/** The account's own threshold and each vault's, run offline against the real compiled contracts: neither can be set so that no governed act reaches it, and a vault's guards who is seated. */
import { seatBarOf } from 'midnight-identity/profile/records-key';
import { describe, expect, it } from 'vitest';

import { pureCircuits } from '../managed/contract/index.js';
import {
  A_RETIREMENT,
  AccountSimulator,
  type Change,
  invitePayloadFor,
  privateStateFor,
  removalPayloadFor
} from './simulator.js';
import { A, B, carrying, govChange, NO_VAULT, VAULT_NOW } from './two-signers-and-a-clock.js';

/* The account's own threshold is always reachable: `setThreshold` refuses more than the seats and `removeSignerAndSetThreshold` refuses to leave fewer signers
 * than the threshold, so no governed act strands the account, and none strands a vault for good. */
describe("the account's own threshold is always reachable, so no vault is stranded forever", () => {
  const liveAccount = async () => {
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    sim.at(VAULT_NOW);
    return sim;
  };

  const governedRound = async (
    sim: AccountSimulator,
    payloadHash: Uint8Array,
    c: Change,
    by: ReturnType<typeof privateStateFor>[] = [A, B]
  ) => {
    await sim.as(carrying(sim, A, c)).propose(payloadHash, NO_VAULT);
    const id = sim.proposalId(payloadHash, c.salt, NO_VAULT);
    for (const who of by.filter((d) => d !== A)) await sim.as(carrying(sim, who, c)).approve(id);
    return id;
  };

  it('the account cannot raise its own threshold above the seats it holds', async () => {
    const sim = await liveAccount();
    const c = govChange(75);
    const id = await governedRound(sim, pureCircuits.setThresholdPayload(3n), c);

    await expect(sim.as(carrying(sim, A, c)).setThreshold(3n, id)).rejects.toThrow(
      /cannot exceed the number of signers/i
    );

    // The number that governs every vault recovery did not move.
    expect(sim.ledger.threshold).toBe(2n);
    expect(sim.ledger.signerLeaves.size()).toBe(2n);
  });

  it('the account cannot remove a signer below its own threshold', async () => {
    const sim = await liveAccount();
    const leafB = sim.leafOf(B);
    const c = govChange(76);
    const id = await governedRound(sim, removalPayloadFor(leafB), c);

    await expect(sim.as(carrying(sim, A, c)).removeSigner(leafB, id)).rejects.toThrow(
      /fewer signers than the threshold/i
    );

    // Still two signers against a threshold of two: the account can still act,
    // and therefore can still lower any vault's bar.
    expect(sim.ledger.signerLeaves.size()).toBe(2n);
    expect(sim.ledger.threshold).toBe(2n);
  });

  it('AND A VAULT HAS THE SAME FLOOR: no removal leaves fewer seats than a vault threshold it raised the bar to', async () => {
    /* Four signers at 2 of 4, a vault at 4: setting it raised the approvals a policy change needs to four, so no removal may leave fewer than four seats;
     * before that, two removals at two approvals each left the vault above the seats with nothing refusing. */
    const C = privateStateFor(3);
    const D = privateStateFor(4);
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    sim.at(VAULT_NOW);
    for (const [who, seed] of [
      [C, 77],
      [D, 78]
    ] as const) {
      const c = govChange(seed);
      const id = await governedRound(sim, invitePayloadFor(who), c);
      await sim.seatInvited(id, sim.invited(who, c));
    }
    expect(sim.ledger.signerLeaves.size()).toBe(4n);

    const VAULT = new Uint8Array(32).fill(0xa1);
    await sim.adoptVault(VAULT, [A, B]);
    const raising = govChange(79);
    const rid = await governedRound(sim, pureCircuits.setVaultThresholdPayload(VAULT, 4n), raising, [A, B, C, D]);
    await sim.as(carrying(sim, A, raising)).setVaultThreshold(VAULT, 4n, rid);

    /* With every signer approving, neither removal may leave three seats against a vault of four. */
    const leaf = sim.leafOf(C);
    const one = govChange(80);
    const id1 = await governedRound(sim, removalPayloadFor(leaf), one, [A, B, C, D]);
    /* RED WHEN a vault threshold no longer raises the bar: the removal then passes at the account's own floor. */
    await expect(sim.as(carrying(sim, A, one)).removeSigner(leaf, id1)).rejects.toThrow(
      /that would leave fewer signers than a policy change needs/
    );
    const both = govChange(81);
    const id2 = await governedRound(sim, pureCircuits.removeAndSetThresholdPayload(leaf, 2n, A_RETIREMENT), both, [
      A,
      B,
      C,
      D
    ]);
    /* RED WHEN the combined removal stops checking the bar after the seat leaves. */
    await expect(sim.as(carrying(sim, A, both)).removeSignerAndSetThreshold(leaf, 2n, id2)).rejects.toThrow(
      /that would leave fewer signers than a policy change needs/
    );
    expect(sim.ledger.signerLeaves.size()).toBe(4n);
    expect(sim.ledger.thresholds.lookup(VAULT)).toBe(4n);
  });
});

/* A vault's own threshold guards who is seated as a policy's highest band does: one above the approvals a policy change needs raises that number and a lower later one never lowers it,
 * and raising past it or lowering needs that many approvals, so short signers can neither seat their way to it nor loosen it. */
describe("a vault's own threshold guards who is seated", () => {
  const C = privateStateFor(3);
  const D = privateStateFor(4);
  const VAULT = new Uint8Array(32).fill(0xa1);
  const OTHER = new Uint8Array(32).fill(0xa2);
  type Who = ReturnType<typeof privateStateFor>;

  const live = async (threshold: bigint) => {
    const sim = await AccountSimulator.liveAccount([A, B, C], threshold);
    sim.at(VAULT_NOW);
    await sim.adoptVault(VAULT, [A, B, C].slice(0, Number(threshold)));
    await sim.adoptVault(OTHER, [A, B, C].slice(0, Number(threshold)), 392);
    return sim;
  };
  const round = async (sim: AccountSimulator, payloadHash: Uint8Array, c: Change, by: Who[]) => {
    await sim.as(carrying(sim, A, c)).propose(payloadHash, NO_VAULT);
    const id = sim.proposalId(payloadHash, c.salt, NO_VAULT);
    for (const who of by.filter((d) => d !== A)) await sim.as(carrying(sim, who, c)).approve(id);
    return id;
  };
  const setVault = async (sim: AccountSimulator, vault: Uint8Array, n: bigint, seed: number, by: Who[]) => {
    const c = govChange(seed);
    const id = await round(sim, pureCircuits.setVaultThresholdPayload(vault, n), c, by);
    return sim.as(carrying(sim, A, c)).setVaultThreshold(vault, n, id);
  };
  const bar = (sim: AccountSimulator) =>
    sim.ledger.thresholds.member(pureCircuits.policyBarKey())
      ? sim.ledger.thresholds.lookup(pureCircuits.policyBarKey())
      : undefined;

  it('SIGNERS AT THE SEAT BAR CANNOT SEAT, RE-SEAT OR REMOVE THEIR WAY TO A STRICTER VAULT', async () => {
    const sim = await live(2n);
    await setVault(sim, VAULT, 3n, 101, [A, B, C]);
    const seat = govChange(102);
    const sid = await round(sim, invitePayloadFor(D), seat, [A, B]);
    /* RED WHEN a vault threshold above the bar does not raise it: two of three seat a fourth leaf they hold. */
    await expect(sim.seatInvited(sid, sim.invited(D, seat))).rejects.toThrow(
      /seating, removing or re-seating a signer needs as many approvals as a policy change needs/
    );
    const swap = govChange(103);
    const wid = await round(sim, pureCircuits.reseatPayload(sim.leafOf(C), sim.leafOf(D), A_RETIREMENT), swap, [A, B]);
    await expect(sim.as(carrying(sim, A, swap)).reseatSigner(sim.leafOf(C), sim.leafOf(D), wid)).rejects.toThrow(
      /seating, removing or re-seating a signer needs as many approvals as a policy change needs/
    );
    const out = govChange(104);
    const oid = await round(sim, removalPayloadFor(sim.leafOf(C)), out, [A, B]);
    /* RED WHEN the removal's seat bar is the account's threshold alone: two of three remove the third. */
    await expect(sim.as(carrying(sim, A, out)).removeSigner(sim.leafOf(C), oid)).rejects.toThrow(
      /seating, removing or re-seating a signer needs as many approvals as a policy change needs/
    );
    expect(sim.ledger.signerLeaves.size()).toBe(3n);
  });

  it('THE SEAT BAR seatBarOf WORKS OUT IS THE ONE THE ACCOUNT HOLDS A SEATING AND A REMOVAL TO', async () => {
    const SEAT_BAR = /seating, removing or re-seating a signer needs as many approvals as a policy change needs/;
    const THRESHOLD_GATE = /not enough approvals yet/;
    /* The number `seatBarOf` makes of the account's threshold and its stored bar. */
    const neededOf = (sim: AccountSimulator) => Number(seatBarOf(sim.ledger.threshold as bigint, bar(sim) ?? null));
    const seat = async (sim: AccountSimulator, who: Who, by: Who[], seed: number) => {
      const c = govChange(seed);
      const id = await round(sim, invitePayloadFor(who), c, by);
      return sim.seatInvited(id, sim.invited(who, c));
    };
    const remove = async (sim: AccountSimulator, who: Who, by: Who[], seed: number) => {
      const c = govChange(seed);
      const id = await round(sim, removalPayloadFor(sim.leafOf(who)), c, by);
      return sim.as(carrying(sim, A, c)).removeSigner(sim.leafOf(who), id);
    };
    const holds = (sim: AccountSimulator, who: Who) => sim.ledger.signerLeaves.member(sim.leafOf(who));

    /* A stored bar of three above a threshold of two: the only case where the account's own bar sits above the threshold
     * gate, so short approvals pass `requireApproved` and reach `requireSeatBar`. */
    const above = await live(2n);
    await setVault(above, VAULT, 3n, 163, [A, B, C]);
    expect(bar(above)).toBe(3n);
    /* RED WHEN: seatBarOf is the threshold alone, below the stored bar. */
    expect(neededOf(above)).toBe(3);
    /* RED WHEN: the account holds a seating to its threshold alone, below the stored bar: two of three seat a fourth. */
    await expect(seat(above, D, [A, B], 164)).rejects.toThrow(SEAT_BAR);
    await seat(above, D, [A, B, C].slice(0, neededOf(above)), 165);
    expect(holds(above, D)).toBe(true);
    /* RED WHEN: the account holds a removal to its threshold alone, below the stored bar: two of four remove one. */
    await expect(remove(above, D, [A, B], 166)).rejects.toThrow(SEAT_BAR);
    await remove(above, D, [A, B, C].slice(0, neededOf(above)), 167);
    expect(holds(above, D)).toBe(false);
    /* RED WHEN: a removal may leave fewer seated than the stored bar: three of three leave two under a bar of three. */
    await expect(remove(above, C, [A, B, C], 168)).rejects.toThrow(
      /that would leave fewer signers than a policy change needs/
    );
    expect(holds(above, C)).toBe(true);

    /* Where the stored bar is none or below the threshold, the seat bar is the threshold, which `requireApproved` already demands,
     * so short approvals never reach `requireSeatBar`; these cases pin that seatBarOf asks for no more than the account does. */
    const unset = await live(2n);
    expect(bar(unset)).toBeUndefined();
    /* RED WHEN: seatBarOf asks for other than the threshold where no bar is stored. */
    expect(neededOf(unset)).toBe(2);
    /* RED WHEN: a seating short of the threshold is refused by anything but the account's threshold gate, or is not refused. */
    await expect(seat(unset, D, [A], 171)).rejects.toThrow(THRESHOLD_GATE);
    /* RED WHEN: the account demands more than the threshold, seating or removing, where no bar is stored. */
    await seat(unset, D, [A, B], 172);
    await remove(unset, D, [A, B], 173);
    expect(holds(unset, D)).toBe(false);

    const below = await live(2n);
    await setVault(below, VAULT, 2n, 166, [A, B]);
    expect(bar(below)).toBe(2n);
    const up = govChange(167);
    const uid = await round(below, pureCircuits.setThresholdPayload(3n), up, [A, B]);
    await below.as(carrying(below, A, up)).setThreshold(3n, uid);
    expect(below.ledger.threshold).toBe(3n);
    /* RED WHEN: seatBarOf is the stored bar alone, below a threshold raised past it. */
    expect(neededOf(below)).toBe(3);
    /* RED WHEN: a seating short of the raised threshold is refused by anything but the account's threshold gate, or is not refused. */
    await expect(seat(below, D, [A, B], 174)).rejects.toThrow(THRESHOLD_GATE);
    /* RED WHEN: the account demands more than the higher of its threshold and its stored bar, seating or removing. */
    await seat(below, D, [A, B, C], 175);
    await remove(below, D, [A, B, C], 176);
    expect(holds(below, D)).toBe(false);
  });

  it('a vault threshold above the bar raises it, and a lower later one never lowers it', async () => {
    const sim = await live(2n);
    expect(bar(sim)).toBeUndefined();
    await setVault(sim, VAULT, 3n, 111, [A, B, C]);
    /* RED WHEN setVaultThreshold does not write the bar. */
    expect(bar(sim)).toBe(3n);
    await setVault(sim, OTHER, 2n, 112, [A, B]);
    /* RED WHEN the bar is written even below it: a lower vault threshold would lower it. */
    expect(bar(sim)).toBe(3n);
    expect(sim.ledger.thresholds.lookup(OTHER)).toBe(2n);
  });

  it('RAISING A VAULT PAST THE BAR, OR LOWERING ONE, NEEDS THE BAR', async () => {
    const sim = await AccountSimulator.liveAccount([A, B, C, D], 2n);
    sim.at(VAULT_NOW);
    await sim.adoptVault(VAULT, [A, B]);
    await sim.adoptVault(OTHER, [A, B], 392);
    /* At a seat bar of two, two of four raise a vault to three, and so the bar to three. */
    await setVault(sim, VAULT, 3n, 121, [A, B]);
    expect(bar(sim)).toBe(3n);
    /* RED WHEN raising past the bar needs only the account's threshold: two would make it four. */
    await expect(setVault(sim, OTHER, 4n, 122, [A, B])).rejects.toThrow(
      /raising a vault's threshold past the approvals a policy change needs, or lowering a vault's threshold, needs that many approvals/
    );
    expect(bar(sim)).toBe(3n);
    /* RED WHEN lowering a vault's threshold needs only the account's threshold. */
    await expect(setVault(sim, VAULT, 2n, 123, [A, B])).rejects.toThrow(
      /raising a vault's threshold past the approvals a policy change needs, or lowering a vault's threshold, needs that many approvals/
    );
    expect(sim.ledger.thresholds.lookup(VAULT)).toBe(3n);
    /* A vault with none of its own reads the account's threshold, so setting it below that lowers it too.
     * RED WHEN an unset vault is read as needing nothing: two would set it to one under a bar of three. */
    await expect(setVault(sim, OTHER, 1n, 124, [A, B])).rejects.toThrow(
      /raising a vault's threshold past the approvals a policy change needs, or lowering a vault's threshold, needs that many approvals/
    );
    expect(sim.ledger.thresholds.member(OTHER)).toBe(false);
    /* Up to the bar, the account's threshold is enough, as before. */
    await setVault(sim, OTHER, 3n, 125, [A, B]);
    expect(sim.ledger.thresholds.lookup(OTHER)).toBe(3n);
    /* Lowered at the bar, the vault's number falls and the bar stays. */
    await setVault(sim, VAULT, 2n, 126, [A, B, C]);
    expect(sim.ledger.thresholds.lookup(VAULT)).toBe(2n);
    expect(bar(sim)).toBe(3n);
  });

  it('BYTES THE COMPANY DOES NOT HOLD AS A VAULT NEVER RAISE THE BAR, but may carry a threshold at or below it', async () => {
    const sim = await live(2n);
    const STRANGER = new Uint8Array(32).fill(0xa3);
    /* RED WHEN setVaultThreshold lets bytes no vault holds raise the bar: three of three would raise it to three. */
    await expect(setVault(sim, STRANGER, 3n, 141, [A, B, C])).rejects.toThrow(
      /that is not a vault this company holds, so its threshold cannot exceed the approvals a policy change needs/
    );
    expect(bar(sim)).toBeUndefined();
    expect(sim.ledger.thresholds.member(STRANGER)).toBe(false);
    /* At the bar a threshold is still set before adoption. RED WHEN the refusal also catches a
     * threshold at or below the bar, which a vault set up before it is adopted needs. */
    await setVault(sim, STRANGER, 2n, 142, [A, B]);
    expect(sim.ledger.thresholds.lookup(STRANGER)).toBe(2n);
    /* Once adopted, the same raise passes and raises the bar. */
    await sim.adoptVault(STRANGER, [A, B], 393);
    await setVault(sim, STRANGER, 3n, 143, [A, B]);
    expect(bar(sim)).toBe(3n);
  });

  it('A THRESHOLD SET BEFORE ITS VAULT IS ADOPTED WRITES THE BAR, SO LOWERING THE THRESHOLD LATER LEAVES THE VAULT GUARDED', async () => {
    const sim = await AccountSimulator.liveAccount([A, B, C], 3n);
    sim.at(VAULT_NOW);
    const LATER = new Uint8Array(32).fill(0xa4);
    /* At the account's threshold of three, which stands in for an unset bar, three set a vault's threshold before adoption. */
    await setVault(sim, LATER, 3n, 151, [A, B, C]);
    const lower = govChange(152);
    const lid = await round(sim, pureCircuits.setThresholdPayload(2n), lower, [A, B, C]);
    await sim.as(carrying(sim, A, lower)).setThreshold(2n, lid);
    await sim.adoptVault(LATER, [A, B], 394);
    const seat = govChange(153);
    const sid = await round(sim, invitePayloadFor(D), seat, [A, B]);
    /* RED WHEN a threshold set on bytes not yet adopted does not write the bar: two of three would seat a
     * fourth leaf they hold and reach the three that vault needs. */
    await expect(sim.seatInvited(sid, sim.invited(D, seat))).rejects.toThrow(
      /seating, removing or re-seating a signer needs as many approvals as a policy change needs/
    );
    expect(sim.ledger.signerLeaves.size()).toBe(3n);
  });

  it('A VAULT AT THE THRESHOLD WRITES THE BAR, SO LOWERING THE THRESHOLD LATER LEAVES IT GUARDED', async () => {
    const sim = await live(3n);
    await setVault(sim, VAULT, 3n, 131, [A, B, C]);
    /* RED WHEN the bar is written only above the threshold standing in for it. */
    expect(bar(sim)).toBe(3n);
    const lower = govChange(132);
    const lid = await round(sim, pureCircuits.setThresholdPayload(2n), lower, [A, B, C]);
    await sim.as(carrying(sim, A, lower)).setThreshold(2n, lid);
    const seat = govChange(133);
    const sid = await round(sim, invitePayloadFor(D), seat, [A, B]);
    await expect(sim.seatInvited(sid, sim.invited(D, seat))).rejects.toThrow(
      /seating, removing or re-seating a signer needs as many approvals as a policy change needs/
    );
  });
});
