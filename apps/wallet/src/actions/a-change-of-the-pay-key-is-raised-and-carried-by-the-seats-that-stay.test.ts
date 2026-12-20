/** The change of the account's pay key from a seat that stays: owed, raised or approved, and carried once no run is open. */
import { describe, expect, it, vi } from 'vitest';

import type {
  GovernedChangeAskedWithoutKeys,
  GovernedOutcome
} from '../../../../packages/web-shared/src/company-change-on-device.js';
import { type Hex, toHex } from '../../../../src/core/crypto.js';
import { newNonceSecret } from '../../../../src/midnight/company-nonce-secret.js';
import { SEALED_KEY_BYTES } from '../../../../src/midnight/on-chain-seal.js';
import { payKeyCommitmentOf } from '../../../../src/midnight/pay-key-commitment.js';
import { payKeyRotatedHere, type PayKeyRotationDoors, payKeyTakenUp, rotationOwedIn } from './pay-key-rotated-here.js';

const LEAF = 'a1'.repeat(32);
const IN_FORCE = newNonceSecret();
const NEW_KEY = newNonceSecret();
/* Of a sealed key's length and format tag, so it is opened; what it opens to is the stand-in opener's answer. */
const WRAP = `01${'c4'.repeat(SEALED_KEY_BYTES - 1)}` as Hex;
const ROUND = { id: 'prp', chainId: 'p1', status: 'open' };

/**
 * A seat holding the new key from the newest change, and the key in force only in its own wrap on the chain; once carried,
 * every published seat holds a copy of the new key unless `unsealed`.
 */
const aSeat = (o: {
  readonly openRuns: number;
  readonly onChain?: Hex;
  readonly outcome: GovernedOutcome;
  readonly unsealed?: boolean;
  readonly pastTheirTime?: readonly Hex[];
  readonly closeFails?: boolean;
}) => {
  const asked: GovernedChangeAskedWithoutKeys[] = [];
  const sealed: Hex[] = [];
  const closed: Hex[] = [];
  const doors: PayKeyRotationDoors = {
    companyKey: async () => ({
      epoch: 1,
      newest: 1,
      payKey: NEW_KEY,
      payKeys: new Map([[payKeyCommitmentOf(NEW_KEY), NEW_KEY]])
    }),
    onChain: async () => ({
      newest: { epoch: 0, commitment: o.onChain ?? payKeyCommitmentOf(IN_FORCE) },
      seats: [{ leaf: LEAF, sealingKey: null, wraps: [WRAP] }],
      openRuns: o.openRuns - closed.length,
      runsPastTheirTime: (o.pastTheirTime ?? []).filter((p) => !closed.includes(p))
    }),
    leaf: async () => LEAF,
    payKeyOpened: async (copy) => (copy.seat === LEAF && copy.sealed === WRAP ? IN_FORCE : null),
    govern: async (a) => {
      asked.push(a);
      return o.outcome;
    },
    sealed: async (key) => {
      sealed.push(key);
      return o.unsealed !== true;
    },
    closedPastItsTime: async (proposal) => {
      if (o.closeFails === true) throw new Error('the wallet sent nothing');
      closed.push(proposal);
    }
  };
  return { doors, asked, sealed, closed };
};

describe('A CHANGE OF THE PAY KEY IS OWED WHEN THE NEWEST KEY CHANGE CARRIES A KEY THE CHAIN DOES NOT HOLD AS ITS NEWEST', () => {
  it('owes the new key, owes nothing once the chain holds it or before any change, and a seat without the key stands aside', () => {
    const now = { epoch: 1, newest: 1, payKey: NEW_KEY };
    /* RED WHEN: a change the chain does not hold yet is not owed. */
    expect(rotationOwedIn(now, { newest: { epoch: 0, commitment: payKeyCommitmentOf(IN_FORCE) } })).toEqual({
      key: NEW_KEY,
      commitment: payKeyCommitmentOf(NEW_KEY)
    });
    /* RED WHEN: a change the chain already carried out is owed again. */
    expect(rotationOwedIn(now, { newest: { epoch: 1, commitment: payKeyCommitmentOf(NEW_KEY) } })).toBeNull();
    expect(rotationOwedIn({ epoch: 0, newest: 0, payKey: null }, { newest: null })).toBeNull();
    /* RED WHEN: a seat that holds no copy of the new key raises or approves a change it cannot check. */
    expect(
      rotationOwedIn(
        { epoch: 0, newest: 1, payKey: null },
        { newest: { epoch: 0, commitment: toHex(new Uint8Array(32)) } }
      )
    ).toBe('not-checked-here');
  });
});

describe('THE SEATS THAT STAY RAISE OR APPROVE THE CHANGE, AND CARRY IT AT THE FIRST MOMENT NO RUN IS OPEN', () => {
  it('with a run open it is raised or approved and left before its carrying out; a dead proposal for it is raised again', async () => {
    const seat = aSeat({ openRuns: 2, outcome: { state: 'ready-to-carry', round: ROUND } });
    const done = await payKeyRotatedHere(seat.doors);
    /* RED WHEN: the change is carried while a run is open, which the account refuses. */
    expect(seat.asked[0]?.stopBeforeCarry).toBe(true);
    expect(done).toEqual({ state: 'waits-for-runs', runs: 2 });
    /* RED WHEN: a proposal a removal voided or past its deadline is approved again rather than raised anew. */
    expect(seat.asked[0]?.passOverDead).toBe(true);
    expect(seat.asked[0]?.change).toEqual({ kind: 'pay-key', commitment: payKeyCommitmentOf(NEW_KEY) });
  });

  it("with no run open it is carried with the new key and the chain's key in force, opened from this seat's own wrap", async () => {
    const seat = aSeat({ openRuns: 0, outcome: { state: 'done', round: null } });
    /* RED WHEN: the change waits though no run is open. */
    expect(await payKeyRotatedHere(seat.doors)).toEqual({ state: 'carried' });
    expect(seat.asked[0]?.stopBeforeCarry).toBe(false);
    /* RED WHEN: the carry answers the account with another key than the one in force or the approved one. */
    expect(seat.asked[0]?.carry?.({ chainId: 'p1', salt: 's1', digest: '', vault: '', summary: '' })).toEqual({
      circuit: 'rotateCompanyKeys',
      commitment: payKeyCommitmentOf(NEW_KEY),
      proposal: 'p1',
      proposalSalt: 's1',
      previousPayKey: IN_FORCE,
      payKey: NEW_KEY
    });
  });

  it('a carried change is done only once every published seat holds the new key, sealed from this seat right after', async () => {
    const all = aSeat({ openRuns: 0, outcome: { state: 'done', round: null } });
    expect(await payKeyRotatedHere(all.doors)).toEqual({ state: 'carried' });
    /* RED WHEN: the carrier does not seal the new key on the chain right after carrying it, to itself and the others. */
    expect(all.sealed).toEqual([NEW_KEY]);
    const short = aSeat({ openRuns: 0, outcome: { state: 'done', round: null }, unsealed: true });
    /* RED WHEN: the change is called done while a seat with a published sealing key holds no copy of the new key. */
    expect(await payKeyRotatedHere(short.doors)).toEqual({ state: 'carried-not-sealed' });
    const left = vi.fn();
    /* RED WHEN: a carried change with seals still owed is not told as a change, so nothing is filed or anchored after it. */
    expect(await payKeyTakenUp({ show: vi.fn() }, left, async () => ({ state: 'carried-not-sealed' }))).toBe(true);
  });

  it('a run past its window is closed first, so it never holds the change; a close that fails leaves it waited on', async () => {
    const dead = 'd1'.repeat(32) as Hex;
    const seat = aSeat({ openRuns: 1, pastTheirTime: [dead], outcome: { state: 'done', round: null } });
    /* RED WHEN: a never-approved run past its window is left open and holds the change of the pay key. */
    expect(await payKeyRotatedHere(seat.doors)).toEqual({ state: 'carried' });
    expect(seat.closed).toEqual([dead]);
    expect(seat.asked[0]?.stopBeforeCarry).toBe(false);
    const stuck = aSeat({
      openRuns: 1,
      pastTheirTime: [dead],
      closeFails: true,
      outcome: { state: 'done', round: null }
    });
    await payKeyRotatedHere(stuck.doors);
    /* RED WHEN: a close that failed is taken as done and the change is carried over a run still open. */
    expect(stuck.asked[0]?.stopBeforeCarry).toBe(true);
    const waiting = aSeat({
      openRuns: 1,
      pastTheirTime: [dead],
      closeFails: true,
      outcome: { state: 'ready-to-carry', round: ROUND }
    });
    /* RED WHEN: a close that failed is dropped, so the change reads as waiting on runs nobody can close from here. */
    expect(await payKeyRotatedHere(waiting.doors)).toEqual({
      state: 'runs-not-closed',
      runs: 1,
      why: 'the wallet sent nothing'
    });
  });

  it('nothing is raised when the chain already holds the newest change', async () => {
    const seat = aSeat({ openRuns: 0, onChain: payKeyCommitmentOf(NEW_KEY), outcome: { state: 'done', round: null } });
    /* RED WHEN: a change the chain carried out is raised again. */
    expect(await payKeyRotatedHere(seat.doors)).toEqual({ state: 'not-owed' });
    expect(seat.asked).toEqual([]);
    const lost = aSeat({
      openRuns: 0,
      onChain: payKeyCommitmentOf(newNonceSecret()),
      outcome: { state: 'done', round: null }
    });
    /* RED WHEN: a seat holding no copy of the chain's key in force raises a change it could never carry. */
    expect(await payKeyRotatedHere(lost.doors)).toEqual({ state: 'in-force-not-held' });
    expect(lost.asked).toEqual([]);
  });
});

describe("THE UPKEEP'S TAKE ON THE CHANGE", () => {
  it('a seat that cannot check the change leaves nothing for later; one that could not do it does; one waiting on runs says so', async () => {
    const ctx = { show: vi.fn() };
    const left = vi.fn();
    /* RED WHEN: a seat that holds no copy of the new key reports the upkeep as not all done at every action. */
    expect(await payKeyTakenUp(ctx, left, async () => ({ state: 'not-checked-here' }))).toBe(false);
    expect(left).not.toHaveBeenCalled();
    /* RED WHEN: a seat holding no key in force, which can do nothing for the change, leaves nothing for later. */
    expect(await payKeyTakenUp(ctx, left, async () => ({ state: 'in-force-not-held' }))).toBe(false);
    expect(left).toHaveBeenCalledTimes(1);
    left.mockClear();
    await payKeyTakenUp(ctx, left, async () => ({ state: 'waits-for-runs', runs: 3 }));
    /* RED WHEN: the person is not told the change waits on the runs still open. */
    expect(ctx.show).toHaveBeenCalledWith({ key: 'act.upkeep.left.pay-key-waits-for-runs', values: { runs: 3 } });
    await payKeyTakenUp(ctx, left, async () => ({ state: 'runs-not-closed', runs: 2, why: 'no key' }));
    /* RED WHEN: the person is not told a run past its time could not be closed, and why. */
    expect(ctx.show).toHaveBeenCalledWith({
      key: 'act.upkeep.left.pay-key-runs-not-closed',
      values: { runs: 2, why: 'no key' }
    });
    expect(left).not.toHaveBeenCalled();
    /* RED WHEN: a change that failed is not left for the next seat action. */
    expect(await payKeyTakenUp(ctx, left, () => Promise.reject(new Error('the chain refused it')))).toBe(false);
    expect(left).toHaveBeenCalledOnce();
    /* RED WHEN: a change carried out is not told to the action as something it changed. */
    expect(await payKeyTakenUp(ctx, left, async () => ({ state: 'carried' }))).toBe(true);
  });
});
