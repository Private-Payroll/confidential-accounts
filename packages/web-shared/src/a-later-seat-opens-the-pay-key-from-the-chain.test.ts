/** A seat seated after the founding seal gets the newest pay key from the chain alone, sealed to it by a seat that holds it. */
import { ml_kem768_x25519 } from '@noble/post-quantum/hybrid.js';
import { describe, expect, it, vi } from 'vitest';

import { pureCircuits } from '../../../contracts/managed/contract/index.js';
import { foundedAndSealed } from '../../../contracts/test/a-founding-seat-that-sealed.js';
import {
  type AccountSimulator,
  change,
  invitedAddressFor,
  invitePayloadFor,
  PAY_RECORD_KEY,
  privateStateFor
} from '../../../contracts/test/simulator.js';
import { fromHex, type Hex, toHex } from '../../../src/core/crypto.js';
import type * as OnChainSeal from '../../../src/midnight/on-chain-seal.js';
import { sealingKeyPairOf, sealPayKeyTo } from '../../../src/midnight/on-chain-seal.js';
import { payKeyOpenerOf } from '../../../src/midnight/on-chain-seal-opened.js';
import {
  ownPayKeyIn,
  type OwnPayKeyOpener,
  ownWrapsIn,
  payKeyWrapsIn,
  type PayKeyWrapsRead,
  seatsOwedThePayKey
} from '../../../src/midnight/pay-key-wraps.js';
import { type PayKeyWrap, type PayKeyWrapDoors, payKeyWrappedHere } from './pay-key-wrapped-here.js';

const sealsMade = vi.hoisted(() => ({ count: 0 }));
vi.mock('../../../src/midnight/on-chain-seal.js', async (original) => {
  const real = await original<typeof OnChainSeal>();
  return {
    ...real,
    sealPayKeyTo: (...args: Parameters<typeof real.sealPayKeyTo>) => {
      sealsMade.count += 1;
      return real.sealPayKeyTo(...args);
    }
  };
});

const F = privateStateFor(1);
const B = privateStateFor(2);
const C = privateStateFor(3);
const FOUNDER = sealingKeyPairOf(new Uint8Array(32).fill(7));
const BS = sealingKeyPairOf(new Uint8Array(32).fill(0x5e));
const UNUSABLE = new Uint8Array(ml_kem768_x25519.lengths.publicKey!).fill(0x5e);
const OTHER_KEY = Uint8Array.from({ length: 32 }, (_, i) => (i === 31 ? 0 : 0x33));
const commitmentOf = (key: Uint8Array) => pureCircuits.payKeyCommitmentOf(key);
const CS = sealingKeyPairOf(new Uint8Array(32).fill(0x6c));
class StoppedHere extends Error {}
const done = (sealed: Hex[]) => ({ sealed, notSealed: [], unwrapped: [] });
/** The wallet's refusal before anything was sent, as its fee refusal marks it. */
const refusedUnsent = (message: string) => Object.assign(new Error(message), { nothingWasSent: true as const });

const seatedWith = async (sim: AccountSimulator, who: typeof F, sealingKey: Uint8Array) => {
  const c = change(0n, 311);
  const invite = invitedAddressFor(who);
  const payload = invitePayloadFor(who, invite);
  await sim.as(sim.applying(F, c)).propose(payload);
  const id = sim.proposalId(payload, c.salt);
  await sim.as(B).approve(id);
  await sim.seatInvited(id, { ...who, invite, proposalSalt: c.salt }, false, 0n, sealingKey);
};

const company = async () => {
  const sim = await foundedAndSealed([F, B]);
  const account = sim.address.toLowerCase() as Hex;
  const leaf = (d: typeof F) => toHex(sim.leafOf(d)) as Hex;
  const stepOf = (
    d: typeof F,
    secretKey: Uint8Array,
    refused: (w: PayKeyWrap) => Error | null = () => null,
    more: Pick<PayKeyWrapDoors, 'held' | 'selfSealing'> = {}
  ) => {
    const sealed = vi.fn(async (w: PayKeyWrap) => {
      const no = refused(w);
      if (no !== null) throw no;
      await sim.as(d).sealToSeat({ recipient: fromHex(w.recipient), wrap: fromHex(w.sealed) });
    });
    const run = () =>
      payKeyWrappedHere({
        account,
        leaf: leaf(d),
        wraps: async () => payKeyWrapsIn(sim.ledger),
        open: payKeyOpenerOf(secretKey, { account, leaf: leaf(d) }),
        commitmentOf,
        sealed,
        stops: (e) => e instanceof StoppedHere,
        ...more
      });
    return { run, sealed };
  };
  return { sim, account, leaf, stepOf };
};

/** The newest key a seat opens from its own wraps, with its epoch, or null. */
const newestIn = async (read: PayKeyWrapsRead, leaf: Hex, open: OwnPayKeyOpener) => {
  const key = await ownPayKeyIn(ownWrapsIn(read, leaf), read.newest!.commitment, open, commitmentOf);
  return key === null ? null : { epoch: read.newest!.epoch, key };
};

describe('the newest pay key reaches a seat seated after the founding seal, from the chain alone', () => {
  it('A LATER SEAT with a usable key is owed, is sealed to once, and opens the newest key with only its own keys', async () => {
    /* RED WHEN a seated seat with a usable key and no wrap is not named owed, or its wrap does not open to the newest key. */
    const { sim, account, leaf, stepOf } = await company();
    const newest = await newestIn(
      payKeyWrapsIn(sim.ledger),
      leaf(F),
      payKeyOpenerOf(FOUNDER.secretKey, { account, leaf: leaf(F) })
    );
    expect(newest).toStrictEqual({ epoch: 0, key: toHex(PAY_RECORD_KEY) });
    expect(seatsOwedThePayKey(payKeyWrapsIn(sim.ledger), account, newest!).map((o) => o.leaf)).toStrictEqual([leaf(B)]);
    const founder = stepOf(F, FOUNDER.secretKey);
    expect(await founder.run()).toStrictEqual(done([leaf(B)]));
    expect(founder.sealed).toHaveBeenCalledTimes(1);
    const opened = await newestIn(
      payKeyWrapsIn(sim.ledger),
      leaf(B),
      payKeyOpenerOf(BS.secretKey, { account, leaf: leaf(B) })
    );
    expect(opened).toStrictEqual({ epoch: 0, key: toHex(PAY_RECORD_KEY) });
    expect(commitmentOf(fromHex(opened!.key))).toStrictEqual(sim.payKeyEpoch(0n)!.commitment);
  });

  it('NOTHING OWED: the step writes nothing once every keyed seat holds the newest wrap', async () => {
    /* RED WHEN the step seals to a seat that already holds a wrap of the newest key. */
    const { stepOf } = await company();
    await stepOf(F, FOUNDER.secretKey).run();
    const again = stepOf(F, FOUNDER.secretKey);
    expect(await again.run()).toStrictEqual(done([]));
    expect(again.sealed).not.toHaveBeenCalled();
  });

  it('AN UNUSABLE KEY: a seat seated with a key the seal cannot use is passed over, and the others are sealed to', async () => {
    /* RED WHEN a seat whose published key the hybrid seal refuses is named owed. */
    const { sim, account, leaf, stepOf } = await company();
    await seatedWith(sim, C, UNUSABLE);
    const owed = seatsOwedThePayKey(payKeyWrapsIn(sim.ledger), account, { epoch: 0, key: toHex(PAY_RECORD_KEY) });
    expect(owed.map((o) => o.leaf)).toStrictEqual([leaf(B)]);
    const step = stepOf(F, FOUNDER.secretKey);
    expect(await step.run()).toStrictEqual(done([leaf(B)]));
    expect(step.sealed).toHaveBeenCalledTimes(1);
  });

  it('ANOTHER KEY SEALED: a wrap that opens to a key off the newest commitment is not used, and the seat stays owed', async () => {
    /* RED WHEN the opened key is used without its commitment checked, or any wrap counts as the newest key's. */
    const { sim, account, leaf, stepOf } = await company();
    const other = sealPayKeyTo({ account, seat: leaf(B), key: toHex(OTHER_KEY), sealingKey: BS.publicKey });
    await sim.as(F).sealToSeat({ recipient: fromHex(leaf(B)), wrap: other });
    expect(
      await newestIn(payKeyWrapsIn(sim.ledger), leaf(B), payKeyOpenerOf(BS.secretKey, { account, leaf: leaf(B) }))
    ).toBeNull();
    expect(await stepOf(B, BS.secretKey).run()).toBe('not-held');
    expect(await stepOf(F, FOUNDER.secretKey).run()).toStrictEqual(done([leaf(B)]));
  });

  it('ONE SEAL REFUSED: the next seat owed is still sealed to, and the refused one is named', async () => {
    const { sim, leaf, stepOf } = await company();
    await seatedWith(sim, C, CS.publicKey);
    const refusal = refusedUnsent('the fee was not paid');
    const step = stepOf(F, FOUNDER.secretKey, (w) => (w.recipient === leaf(B) ? refusal : null));
    /* RED WHEN one refused seal ends the step, so every seat owed after it waits on the next upkeep. */
    expect(await step.run()).toStrictEqual({
      sealed: [leaf(C)],
      notSealed: [{ leaf: leaf(B), why: refusal }],
      unwrapped: [leaf(B)]
    });
    expect(step.sealed).toHaveBeenCalledTimes(2);
    /* RED WHEN an error that stops the whole step is taken as one seal refused and the step goes on. */
    const stopped = stepOf(F, FOUNDER.secretKey, () => new StoppedHere('stopped'));
    await expect(stopped.run()).rejects.toBeInstanceOf(StoppedHere);
    expect(stopped.sealed).toHaveBeenCalledTimes(1);
  });

  it('A KEY HELD FROM A CHANGE: a seat with no wrap of the newest key seals it to itself and the others from the key it holds', async () => {
    const { leaf, stepOf } = await company();
    /* RED WHEN a seat holding the newest key from a change of the key, with no wrap of it yet, seals nothing. */
    const held = async () => [toHex(OTHER_KEY), toHex(PAY_RECORD_KEY)];
    expect(await stepOf(B, BS.secretKey, () => null, { held }).run()).toStrictEqual(done([leaf(B)]));
    /* RED WHEN a held key is taken as the newest without its commitment checked. */
    const { stepOf: other } = await company();
    expect(await other(B, BS.secretKey, () => null, { held: async () => [toHex(OTHER_KEY)] }).run()).toBe('not-held');
  });

  it('A SEAT WITH A COPY OF ITS OWN SEALS ITSELF: no other seat seals to it, and a seat with no copy is sealed to', async () => {
    const { sim, account, leaf, stepOf } = await company();
    await seatedWith(sim, C, CS.publicKey);
    const copyOf = (at: Hex, seat: Hex, sealingKey: Uint8Array) =>
      toHex(sealPayKeyTo({ account: at, seat, key: toHex(PAY_RECORD_KEY), sealingKey }));
    const step = stepOf(F, FOUNDER.secretKey, () => null, {
      selfSealing: async () => new Map([[leaf(B), copyOf(account, leaf(B), BS.publicKey)]])
    });
    /* RED WHEN a seat seals to every seat owed, so a change of the key costs one transaction per seat on one device. */
    expect(await step.run()).toStrictEqual({ sealed: [leaf(C)], notSealed: [], unwrapped: [leaf(B)] });
    expect(step.sealed).toHaveBeenCalledTimes(1);
    const again = await company();
    await seatedWith(again.sim, C, CS.publicKey);
    const wrong = again.stepOf(F, FOUNDER.secretKey, () => null, {
      selfSealing: async () => new Map([[again.leaf(B), copyOf(again.account, again.leaf(B), CS.publicKey)]])
    });
    /* RED WHEN a seat whose copy in the change is not the seal owed is left to seal itself, so it never holds the key. */
    expect(await wrong.run()).toStrictEqual(done([again.leaf(B), again.leaf(C)]));
    /* RED WHEN the seat that holds a copy does not seal to itself. */
    expect(
      await stepOf(B, BS.secretKey, () => null, { held: async () => [toHex(PAY_RECORD_KEY)] }).run()
    ).toStrictEqual(done([leaf(B)]));
  });

  it('TWO FIRST WRAPS AT ONCE: a seal that went and left no wrap, as the second of two does, is made once more', async () => {
    const { sim, leaf, stepOf } = await company();
    await seatedWith(sim, C, CS.publicKey);
    let lost = 0;
    const raced = stepOf(F, FOUNDER.secretKey, (w) =>
      w.recipient === leaf(C) && lost++ === 0 ? new Error('the call failed on the chain') : null
    );
    /* RED WHEN the seal that lost to another writer's first wrap is left to the next upkeep. */
    expect(await raced.run()).toStrictEqual(done([leaf(B), leaf(C)]));
    expect(raced.sealed).toHaveBeenCalledTimes(3);
    const { sim: sim2, leaf: leaf2, stepOf: stepOf2 } = await company();
    await seatedWith(sim2, C, CS.publicKey);
    const failing = new Error('the call failed on the chain');
    const never = stepOf2(F, FOUNDER.secretKey, (w) => (w.recipient === leaf2(C) ? failing : null));
    /* RED WHEN a seal tried twice is tried again without end, or the seat still without a wrap is not named. */
    expect(await never.run()).toStrictEqual({
      sealed: [leaf2(B)],
      notSealed: [{ leaf: leaf2(C), why: failing }],
      unwrapped: [leaf2(C)]
    });
    expect(never.sealed).toHaveBeenCalledTimes(3);
  });

  it('ONE SEAL A SEAT IN A STEP: a seat read three times in one step has its wrap of the newest key made once', async () => {
    const { sim, leaf, stepOf } = await company();
    await seatedWith(sim, C, CS.publicKey);
    let lost = 0;
    const raced = stepOf(F, FOUNDER.secretKey, (w) =>
      w.recipient === leaf(C) && lost++ === 0 ? new Error('the call failed on the chain') : null
    );
    sealsMade.count = 0;
    expect(await raced.run()).toStrictEqual(done([leaf(B), leaf(C)]));
    /* RED WHEN: the step makes a seat's wrap again for each read of the chain it takes, though the wrap is the same. */
    expect(sealsMade.count).toBe(payKeyWrapsIn(sim.ledger).seats.filter((s) => s.sealingKey !== null).length);
  });

  it('A WRAP NOT OF A SEALED KEY: bytes of the right length under another format tag are never opened', async () => {
    const { sim, account, leaf } = await company();
    const read = payKeyWrapsIn(sim.ledger);
    const own = read.seats.find((x) => x.leaf === leaf(F))!;
    const retagged = `00${own.wraps[0]!.slice(2)}` as Hex;
    const open = vi.fn(payKeyOpenerOf(FOUNDER.secretKey, { account, leaf: leaf(F) }));
    const seats = read.seats.map((x) => (x.leaf === leaf(F) ? { ...x, wraps: [retagged] } : x));
    /* RED WHEN a value another seat may have written under this seat is opened before its format tag is checked. */
    expect(await newestIn({ ...read, seats }, leaf(F), open)).toBeNull();
    expect(open).not.toHaveBeenCalled();
  });

  it('NO PAY KEY ON THE CHAIN: nothing is owed or sealed, and the seat is not said to lack it', async () => {
    const sealed = vi.fn(async () => undefined);
    const run = payKeyWrappedHere({
      account: 'c0'.repeat(32),
      leaf: 'a1'.repeat(32),
      wraps: async () => ({
        newest: null,
        seats: [{ leaf: 'a1'.repeat(32), sealingKey: null, wraps: [] }],
        openRuns: 0,
        runsPastTheirTime: []
      }),
      open: payKeyOpenerOf(FOUNDER.secretKey, { account: 'c0'.repeat(32), leaf: 'a1'.repeat(32) }),
      commitmentOf,
      sealed,
      stops: () => false
    });
    /* RED WHEN an account holding no pay key yet is told as a seat that does not hold the newest one. */
    expect(await run).toStrictEqual(done([]));
    expect(sealed).not.toHaveBeenCalled();
  });

  it('AN OPEN-RUN COUNT PAST WHAT A NUMBER HOLDS EXACTLY is refused, never rounded', async () => {
    const sim = await foundedAndSealed([F, B]);
    const over = new Proxy(sim.ledger, { get: (t, k) => (k === 'openRuns' ? 2n ** 53n : Reflect.get(t, k)) });
    /* RED WHEN the count is rounded into a number, so a device could read the runs open as fewer than the account holds. */
    expect(() => payKeyWrapsIn(over)).toThrow(RangeError);
    expect(payKeyWrapsIn(sim.ledger).openRuns).toBe(0);
  });
});
