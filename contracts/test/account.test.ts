import { beforeEach, describe, expect, it } from 'vitest';

import { pureCircuits } from '../managed/contract/index.js';
import type { AccountPrivateState } from '../src/witnesses.js';
import { AccountSimulator, change, FIRST_PAY_KEY_COMMITMENT, privateStateFor, ZERO_32 } from './simulator.js';

/** The account contract's own rules, run on the compiled circuits: chosen for what they would cost to get wrong. */

const ADA = 1,
  BLAKE = 2,
  CLEO = 3,
  MALLORY = 9;

describe('confidential account contract', () => {
  let ada: AccountPrivateState;
  let blake: AccountPrivateState;
  let cleo: AccountPrivateState;
  let mallory: AccountPrivateState;
  let sim: AccountSimulator;
  /** Who is seated, in seating order — `addSigners` is cumulative. */
  let seated: AccountPrivateState[] = [];
  /** A fresh salt per governed round, so two fixture rounds never collide. */
  let roundSeed = 310;

  /** Ada deploys. Every account is founded at one seat and one approval; `addSigners` seats the rest through approved rounds. */
  const deploy = async () => {
    ada = privateStateFor(ADA);
    blake = privateStateFor(BLAKE);
    cleo = privateStateFor(CLEO);
    mallory = privateStateFor(MALLORY);
    sim = await AccountSimulator.create(ada);
    seated = [ada];
    roundSeed = 310;
    return sim;
  };

  /** Seats `people` through approved rounds and raises the threshold to the seat count. Cumulative: each round needs
   * the approvals of everyone already seated, and `deploy()` resets the roster. */
  const addSigners = async (...people: AccountPrivateState[]) => {
    for (const p of people) {
      await sim.seatSigner(p, [...seated], roundSeed++);
      seated.push(p);
    }
    await sim.raiseThreshold(BigInt(seated.length), seated, roundSeed++);
    sim.as(ada);
  };

  /** Propose, and hand back the id the chain knows it by. */
  const propose = async (payload: Uint8Array, c = change(0n, 41)) => {
    await sim.as(sim.applying(ada, c)).propose(payload);
    return sim.proposalId(payload, c.salt);
  };

  beforeEach(async () => {
    await deploy();
  });

  /* ---------------- deployment ---------------- */

  it('deploys with the founding signer as its only seat and keeping no books', async () => {
    /* The founding signer's leaf is a constructor argument, so the one seat belongs to a person, not the deploying device;
     * whose seat it is, is `what-a-signer-is.test.ts`'s. */
    /* One seat and a threshold of one: the only state the constructor can produce, so a founding threshold of zero or
     * above the seats cannot be made. */
    expect(sim.ledger.threshold).toBe(1n);
    expect(sim.ledger.signerLeaves.size()).toBe(1n);
    expect(sim.ledger.proposals.size()).toBe(0n);
    /* There is no balance field at all: the account is an authority over a vault, not a holder of money. */
    const fields = Object.keys(sim.ledger);
    /* A field that exists comes first: without it the absences below would pass over an empty list. */
    expect(fields).toContain('movements');
    expect(fields).not.toContain('assetBalances');
    expect(fields).not.toContain('settled');
    // And nothing else grew a balance in their place.
    expect(fields.filter((f) => /balance/i.test(f))).toEqual([]);
  });

  it('writes the first pay-key epoch with its commitment and nothing earlier', () => {
    // RED WHEN: the constructor writes no first epoch, another commitment, or an earlier key for epoch 0.
    expect(sim.ledger.payKeyEpochs.size()).toBe(1n);
    expect(sim.ledger.payKeyEpochs.lookup(0n)).toEqual({ commitment: FIRST_PAY_KEY_COMMITMENT, earlier: ZERO_32 });
  });

  it('refuses a company founded without its first pay-key commitment', async () => {
    // RED WHEN: an account can be made whose first epoch commits to no pay key.
    await expect(AccountSimulator.create(ada, undefined, undefined, ZERO_32)).rejects.toThrow(
      /a company needs its first pay-key commitment/u
    );
  });

  it('derives one asset blinding from one first pay key, and another from another', () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => (i === 31 ? 0 : i + 1));
    const other = Uint8Array.from(key, (b, i) => (i === 0 ? b ^ 1 : b));
    // RED WHEN: the blinding depends on anything but the key, or ignores the key.
    expect(pureCircuits.assetBlindingOf(key)).toEqual(pureCircuits.assetBlindingOf(Uint8Array.from(key)));
    expect(pureCircuits.assetBlindingOf(key)).not.toEqual(pureCircuits.assetBlindingOf(other));
  });

  /* ---------------- membership ---------------- */

  it('refuses anyone who is not in the signer tree', async () => {
    // Mallory holds a perfectly good key. It is simply not one of ours.
    await expect(sim.as(mallory).propose(new Uint8Array(32))).rejects.toThrow(/not a signer/i);
  });

  it('does not publish who the signers are', async () => {
    // Two more signers, seated through approved rounds; this test is about what the ledger reveals.
    await deploy();
    await addSigners(blake, cleo);
    // The tree exposes a root and a size and names no member: RED WHEN a set of signers replaces it.
    const keys = Object.keys(sim.ledger);
    expect(keys).not.toContain('signerList');
    expect(sim.ledger.signers.root()).toBeDefined();
    expect(typeof Reflect.get(sim.ledger.signers, Symbol.iterator)).toBe('undefined');
  });

  /* A signer's leaf is a blinded commitment, never their public key, so no one can find or confirm a signer from it. */
  it('does not let an observer locate a signer from their public identity', async () => {
    await deploy();
    await addSigners(blake, cleo);
    // Knowing Blake's public identity does not find him: the leaf is blinded by a factor only his device holds.
    expect(sim.ledger.signers.findPathForLeaf(sim.publicKeyOf(blake))).toBeUndefined();
    expect(sim.leafOf(blake)).not.toEqual(sim.publicKeyOf(blake));
  });

  it('does not let an observer confirm a guessed signer', async () => {
    await addSigners(blake);
    // The attacker guesses correctly that Blake is a signer, and even guesses
    // his secret key. Without the blinding factor the guess is unconfirmable.
    const guess = { ...blake, blinding: new Uint8Array(32) };
    expect(sim.leafOf(guess)).not.toEqual(sim.leafOf(blake));
    expect(sim.ledger.signers.findPathForLeaf(sim.leafOf(guess))).toBeUndefined();
  });

  it('refuses a signer who has lost their blinding factor', async () => {
    await addSigners(blake);
    const id = await propose(new Uint8Array(32));
    // Without his blinding factor Blake cannot make his leaf, so cannot prove membership: recovery must cover it too.
    const amnesiac = { ...blake, blinding: new Uint8Array(32).fill(9) };
    await expect(sim.as(amnesiac).approve(id)).rejects.toThrow();
  });

  it('gives two signers with the same blinding factor different leaves', async () => {
    // Blinding hides identity; it must not collapse it. Distinct keys have to
    // produce distinct leaves even if the randomness were somehow reused.
    const b = { ...blake, blinding: ada.blinding };
    expect(sim.leafOf(b)).not.toEqual(sim.leafOf(ada));
  });

  /* ---------------- approval ---------------- */

  it('refuses a second approval from the same signer', async () => {
    await addSigners(blake);
    const c = change(0n, 41);
    const id = await propose(new Uint8Array(32), c);
    await sim.as(sim.applying(blake, c)).approve(id);
    // The nullifier is already burned. Without this, one signer reaches any
    // threshold alone and M of N means nothing.
    await expect(sim.as(sim.applying(blake, c)).approve(id)).rejects.toThrow(/already approved/i);
    /* The raiser's approval is burned by the raise itself, so the raiser is refused too. */
    await expect(sim.as(sim.applying(ada, c)).approve(id)).rejects.toThrow(/already approved/i);
    expect(sim.approvalsFor(id)).toBe(2n);
  });

  it('COUNTS EVERY APPROVAL, AND COUNTS EACH ONE ONCE — the number the threshold is read against', async () => {
    /* The approval count itself: a count stuck at zero would also refuse one approval short, so the count is read.
     * RED WHEN `approve` stops counting. */
    await addSigners(blake, cleo);
    const c = change(0n, 43);
    const id = await propose(new Uint8Array(32), c);

    // One once raised, the raiser's own - a proposal starts at its raise rather
    // than at whatever the map happened to hold for a previous id.
    expect(sim.approvalsFor(id)).toBe(1n);

    await sim.as(sim.applying(blake, c)).approve(id);
    expect(sim.approvalsFor(id)).toBe(2n);

    await sim.as(sim.applying(cleo, c)).approve(id);
    expect(sim.approvalsFor(id)).toBe(3n);
  });

  it('does not let a non-signer approve', async () => {
    await addSigners(blake);
    const id = await propose(new Uint8Array(32));
    await expect(sim.as(mallory).approve(id)).rejects.toThrow(/not a signer/i);
  });

  it('refuses to approve a proposal that does not exist', async () => {
    await expect(sim.as(ada).approve(new Uint8Array(32).fill(9))).rejects.toThrow(/no open proposal/i);
  });

  it('holds a second proposal open alongside the first', async () => {
    /* Several proposals may be open at once: each approval is bound to its own proposal's id. */
    const a = await propose(new Uint8Array(32), change(0n, 41));
    const b = await propose(new Uint8Array(32).fill(1), change(0n, 42));
    expect(a).not.toEqual(b);
    expect(sim.isOpen(a)).toBe(true);
    expect(sim.isOpen(b)).toBe(true);
    expect(sim.ledger.proposals.size()).toBe(2n);
  });

  it('refuses the identical proposal twice', async () => {
    /* Two proposals with the same id are one map entry, so the second would take the first's approvals: refused. A
     * fresh salt means this arises only from a deliberate replay. */
    const c = change(0n, 41);
    const payload = new Uint8Array(32);
    await propose(payload, c);
    await expect(sim.as(sim.applying(ada, c)).propose(payload)).rejects.toThrow(/already open/i);
  });

  /* ---------------- one proposal does not disturb another ---------------- */

  it('lets the same signer approve again after a cancellation', async () => {
    await addSigners(blake);
    const first = change(0n, 41);
    const id = await propose(new Uint8Array(32), first);
    await sim.as(sim.applying(blake, first)).approve(id);
    await sim.as(ada).cancel(id);

    const second = change(0n, 43);
    const next = await propose(new Uint8Array(32).fill(3), second);
    await expect(sim.as(sim.applying(blake, second)).approve(next)).resolves.not.toThrow();
  });

  it('carries no approvals from a cancelled proposal to a new one', async () => {
    await addSigners(blake);
    const first = change(0n, 41);
    const id = await propose(new Uint8Array(32), first);
    await sim.as(sim.applying(blake, first)).approve(id);
    expect(sim.approvalsFor(id)).toBe(2n);

    await sim.as(ada).cancel(id);
    expect(sim.isOpen(id)).toBe(false);

    const second = change(0n, 43);
    const next = await propose(new Uint8Array(32).fill(4), second);
    /* A count is per proposal, so a new proposal starts at its raiser's one approval and inherits none. */
    expect(sim.approvalsFor(next)).toBe(1n);
    /* Probed through `setThreshold`, which goes through `requireApproved` and refuses for the same reason. */
    await expect(sim.as(sim.applying(ada, second)).setThreshold(2n, next)).rejects.toThrow(/not enough approvals/i);
  });

  it('cancels one proposal without touching another', async () => {
    /* Withdrawing one proposal costs no other proposal its approvals. */
    await addSigners(blake);
    const first = change(0n, 41);
    const second = change(0n, 43);
    const a = await propose(new Uint8Array(32), first);
    const b = await propose(new Uint8Array(32).fill(1), second);
    await sim.as(sim.applying(blake, second)).approve(b);

    await sim.as(ada).cancel(a);

    expect(sim.isOpen(a)).toBe(false);
    expect(sim.isOpen(b)).toBe(true);
    expect(sim.approvalsFor(b)).toBe(2n);
  });

  /* ---------------- the tree is plain, not historic ---------------- */

  /* A membership proof is checked against the current root only: a tree accepting any past root would let a removed
   * signer prove membership for ever. */
  it('refuses a membership proof taken before the signer set changed', async () => {
    await deploy();
    await addSigners(blake);
    /* Blake's pinned path is held here, not written onto `blake`: seating Cleo approves as blake, and a stale pin on
     * the device would be refused there. */
    const pinned = sim.pathFor(blake);

    // Still good against the tree it was taken from.
    const c = change(0n, 41);
    const id = await propose(new Uint8Array(32), c);
    await expect(sim.as({ ...sim.applying(blake, c), pinnedPath: pinned }).approve(id)).resolves.not.toThrow();
    await sim.as(ada).cancel(id);

    // The tree moves on, so the root moves, so the cached proof is stale.
    await addSigners(cleo);

    const c2 = change(0n, 43);
    const id2 = await propose(new Uint8Array(32).fill(2), c2);
    await expect(sim.as({ ...sim.applying(blake, c2), pinnedPath: pinned }).approve(id2)).rejects.toThrow(
      /not a signer/
    );

    // And Blake is not locked out — he is one re-derived path away.
    await expect(sim.as({ ...sim.applying(blake, c2), pinnedPath: null }).approve(id2)).resolves.not.toThrow();
  });

  it('rejects a forged membership path', async () => {
    await addSigners(blake);
    // Mallory replays Blake's path with her own key. The leaf in the path does
    // not match the public key her secret derives, so the root will not check.
    mallory.pinnedPath = sim.pathFor(blake);
    const id = await propose(new Uint8Array(32));
    await expect(sim.as(mallory).approve(id)).rejects.toThrow();
  });
});
