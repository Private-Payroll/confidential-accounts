/**
 * Each seat publishes its own sealing key once and is sealed the newest pay key by any holder of it; a new pay key
 * starts an epoch that keeps the previous key masked by the new one; a seat that leaves takes its seals with it.
 */
import { fromHex, type Hex, toHex } from 'vaults-core/core/crypto.js';
import {
  cellsOf,
  contextOf,
  KEY_BYTES,
  SEALED_KEY_BYTES,
  sealedLengthOf,
  sealingKeyPairOf,
  sealPayKeyTo
} from 'vaults-core/midnight/on-chain-seal.js';
import { openSealed, payKeyOpenerOf } from 'vaults-core/midnight/on-chain-seal-opened.js';
import { ownPayKeyIn, ownWrapsIn, payKeyWrapsIn } from 'vaults-core/midnight/pay-key-wraps.js';
import { describe, expect, it } from 'vitest';

import { pureCircuits } from '../managed/contract/index.js';
import {
  A_RETIREMENT,
  AccountSimulator,
  AN_INVITEES_SEALING_KEY,
  type Change,
  change,
  invitedAddressFor,
  invitePayloadFor,
  PAY_RECORD_KEY,
  privateStateFor,
  removalPayloadFor
} from './simulator.js';

const A = privateStateFor(1);
const B = privateStateFor(2);
const C = privateStateFor(3);
const NEXT_KEY = Uint8Array.from({ length: 32 }, (_, i) => (i === 31 ? 0 : (i * 5 + 9) & 0xff));
const NOW = 1_800_000_000;
const PAYROLL = new Uint8Array(32).fill(0xa1);
const shaped = (n: number) => Uint8Array.from({ length: 32 }, (_, i) => (i === 31 ? 0 : n));
const sealingKey = (n: number) => sealingKeyPairOf(new Uint8Array(32).fill(n)).publicKey;
const wrap = (n: number) => new Uint8Array(sealedLengthOf(KEY_BYTES)).fill(n);
type Device = ReturnType<typeof privateStateFor>;

/** The first sealing key pair, from seeds 1, 2, ..., whose `pick` holds. */
const firstPairWhere = (pick: (pair: ReturnType<typeof sealingKeyPairOf>) => boolean) => {
  for (let n = 1; ; n++) {
    const pair = sealingKeyPairOf(Uint8Array.from({ length: 32 }, (_, i) => (i < 4 ? (n >> (8 * i)) & 0xff : 0)));
    if (pick(pair)) return pair;
  }
};
const KEY_ENDING_IN_ZERO = firstPairWhere((p) => p.publicKey.at(-1) === 0).publicKey;
const publishedOn = (sim: AccountSimulator, leaf: Uint8Array) =>
  payKeyWrapsIn(sim.ledger).seats.find((s) => s.leaf === toHex(leaf))?.sealingKey;

const approved = async (sim: AccountSimulator, payload: Uint8Array, c: Change, approvers: Device[]) => {
  await sim.as(sim.applying(approvers[0]!, c)).propose(payload);
  const id = sim.proposalId(payload, c.salt);
  for (const d of approvers.slice(1)) await sim.as(sim.applying(d, c)).approve(id);
  return id;
};

/** Raises, approves and carries the change to `key` as epoch 1, from a device that holds it. */
const rotateTo = async (sim: AccountSimulator, key: Uint8Array, seed = 71) => {
  const commitment = pureCircuits.payKeyCommitmentOf(key);
  const c = change(0n, seed);
  const id = await approved(sim, pureCircuits.payKeyPayload(commitment), c, [A, B]);
  const holder = { ...sim.applying(A, c), payKeys: { '0': PAY_RECORD_KEY, '1': key } };
  return sim.as(holder).rotateCompanyKeys(commitment, id);
};

/** An account whose founder has published its sealing key; every invited seat published its own as it took the seat. */
const published = async (devices: Device[]) => {
  const sim = await AccountSimulator.liveAccount(devices, 2n);
  await sim.as(devices[0]!).sealToSeat({ sealingKey: sealingKey(1) });
  return sim;
};

describe("a seat's sealing key is its own, published once", () => {
  it('ONCE PER SEAT: a seat publishes its own sealing key, and a second publish is refused', async () => {
    /* RED WHEN a seat can publish its sealing key a second time, over its first. */
    const sim = await AccountSimulator.create(A);
    expect(sim.sealingKeyOf(sim.leafOf(A))).toBeUndefined();
    await sim.as(A).sealToSeat({ sealingKey: sealingKey(1) });
    expect(sim.sealingKeyOf(sim.leafOf(A))).toEqual(sealingKey(1));
    await expect(sim.as(A).sealToSeat({ sealingKey: sealingKey(9) })).rejects.toThrow(
      /already published its sealing key/
    );
    expect(sim.sealingKeyOf(sim.leafOf(A))).toEqual(sealingKey(1));
  });

  it("AN INVITEE'S KEY is on the chain from the call that seats it, and a second publish is refused", async () => {
    /* RED WHEN seatInvited does not put the invitee's own sealing key under the leaf it seats. */
    const sim = await AccountSimulator.create(A);
    await sim.seatSigner(B, [A]);
    expect(sim.sealingKeyOf(sim.leafOf(B))).toEqual(AN_INVITEES_SEALING_KEY);
    await expect(sim.as(B).sealToSeat({ sealingKey: sealingKey(2) })).rejects.toThrow(
      /already published its sealing key/
    );
    expect(sim.sealingKeyOf(sim.leafOf(B))).toEqual(AN_INVITEES_SEALING_KEY);
  });

  it('nobody but a seated signer publishes', async () => {
    /* RED WHEN a device with no seat on the account can publish a sealing key. */
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    await expect(sim.as(C).sealToSeat({ sealingKey: sealingKey(3) })).rejects.toThrow();
    expect(sim.sealingKeyOf(sim.leafOf(C))).toBeUndefined();
  });
});

describe('the newest pay key is sealed to a seat by whoever holds it', () => {
  it("TWO WRITERS: A's and B's wraps to B are both kept, and a writer's second wrap replaces only its own", async () => {
    /* RED WHEN a second writer's wrap wipes the first's, or a writer's new wrap leaves its old one beside it. */
    const sim = await published([A, B]);
    const toB = sim.leafOf(B);
    await sim.as(A).sealToSeat({ recipient: toB, wrap: wrap(0xa1) });
    await sim.as(B).sealToSeat({ recipient: toB, wrap: wrap(0xb1) });
    const both = [...sim.wrapsTo(toB).values()];
    expect(both).toHaveLength(2);
    expect(both).toContainEqual(wrap(0xa1));
    expect(both).toContainEqual(wrap(0xb1));
    await sim.as(A).sealToSeat({ recipient: toB, wrap: wrap(0xa2) });
    const after = [...sim.wrapsTo(toB).values()];
    expect(after).toHaveLength(2);
    expect(after).toContainEqual(wrap(0xa2));
    expect(after).toContainEqual(wrap(0xb1));
  });

  it("THE FOUNDING SEAL: the founding seat's key and its own wrap in one call, opening to epoch 0's key", async () => {
    /* RED WHEN the device seals another key, or to another place, than the account's epoch-0 key to its own seat. */
    const sim = await AccountSimulator.create(A);
    const own = sealingKeyPairOf(new Uint8Array(32).fill(7));
    const leaf = sim.leafOf(A);
    const sealed = sealPayKeyTo({
      account: sim.address.toLowerCase(),
      seat: toHex(leaf),
      key: toHex(PAY_RECORD_KEY),
      sealingKey: own.publicKey
    });
    await sim.as(A).sealToSeat({ sealingKey: own.publicKey, recipient: leaf, wrap: sealed });
    const [onChain] = [...sim.wrapsTo(leaf).values()];
    const opened = openSealed({
      sealed: onChain!,
      secretKey: own.secretKey,
      context: contextOf(fromHex(sim.address.toLowerCase()), leaf),
      plaintextBytes: 32
    });
    expect(sim.sealingKeyOf(leaf)).toEqual(own.publicKey);
    expect(pureCircuits.payKeyCommitmentOf(opened)).toEqual(sim.payKeyEpoch(0n)!.commitment);
  });

  it('A WRAP TO A SEAT WITH NO PUBLISHED SEALING KEY is refused, and so is one to a leaf not seated', async () => {
    /* RED WHEN a wrap is kept for a leaf that has published no sealing key, or is not seated. */
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    await expect(sim.as(B).sealToSeat({ recipient: sim.leafOf(A), wrap: wrap(1) })).rejects.toThrow(
      /has not published a sealing key yet/
    );
    await expect(sim.as(A).sealToSeat({ recipient: sim.leafOf(C), wrap: wrap(1) })).rejects.toThrow(
      /not seated on this account/
    );
    expect(sim.wrapsTo(sim.leafOf(A)).size).toBe(0);
  });

  it('A WRITER THAT CANNOT PROVE THE NEWEST KEY is refused, before and after a rotation', async () => {
    /* RED WHEN a wrap is kept from a device that cannot open the newest epoch's commitment. */
    const sim = await published([A, B]);
    const withoutKey = privateStateFor(1, 7);
    await expect(sim.as(withoutKey).sealToSeat({ recipient: sim.leafOf(B), wrap: wrap(1) })).rejects.toThrow(
      /does not hold the company's pay key/
    );
    await rotateTo(sim, NEXT_KEY);
    await expect(sim.as(A).sealToSeat({ recipient: sim.leafOf(B), wrap: wrap(1) })).rejects.toThrow(
      /does not hold the company's pay key/
    );
    const holder = { ...A, payKeys: { '1': NEXT_KEY } };
    await sim.as(holder).sealToSeat({ recipient: sim.leafOf(B), wrap: wrap(2) });
    expect([...sim.wrapsTo(sim.leafOf(B)).values()]).toEqual([wrap(2)]);
  });

  it('AN UNSHAPED PAY KEY is refused: a key whose last byte is set cannot carry a link', async () => {
    /* RED WHEN a wrap is kept while the newest pay key has its last byte set. */
    const unshaped = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    const founder = { ...A, payKeys: { '0': unshaped } };
    const sim = await AccountSimulator.create(founder, undefined, undefined, pureCircuits.payKeyCommitmentOf(unshaped));
    await sim.as(founder).sealToSeat({ sealingKey: sealingKey(1) });
    await expect(sim.as(founder).sealToSeat({ recipient: sim.leafOf(founder), wrap: wrap(1) })).rejects.toThrow(
      /not one a company can use/
    );
  });
});

describe('a new pay key starts an epoch linked to the one before', () => {
  it('THE LINK: epoch 1 keeps epoch 0 masked by the new key, and epoch 0 links to nothing', async () => {
    /* RED WHEN epoch 1's earlier entry does not open to epoch 0's key under the new key. */
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    await rotateTo(sim, NEXT_KEY);
    expect(sim.payKeyEpoch(0n)!.earlier).toEqual(new Uint8Array(32));
    const one = sim.payKeyEpoch(1n)!;
    expect(one.commitment).toEqual(pureCircuits.payKeyCommitmentOf(NEXT_KEY));
    expect(pureCircuits.earlierSecretOf(one.earlier, NEXT_KEY)).toEqual(PAY_RECORD_KEY);
    expect(one.earlier).not.toEqual(PAY_RECORD_KEY);
  });

  it('WHILE A RUN IS OPEN the key does not change', async () => {
    /* RED WHEN the pay key changes while a run is still open. */
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    sim.at(NOW);
    await sim.adoptVault(PAYROLL, [A, B]);
    await sim.as(sim.applying(A, change(0n, 81))).proposeRun({
      root: new Uint8Array(32).fill(3),
      payees: 1n,
      from: BigInt(NOW - 3_600),
      until: BigInt(NOW + 3_600),
      vault: PAYROLL
    });
    await expect(rotateTo(sim, NEXT_KEY)).rejects.toThrow(/a run is still open/);
    expect(sim.payKeyEpoch(1n)).toBeUndefined();
  });

  it("refuses a new key the carrier's device does not hold, and an unshaped new key", async () => {
    /* RED WHEN a new epoch is written for a key the carrier's device does not hold, or for an unshaped key. */
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    const commitment = pureCircuits.payKeyCommitmentOf(NEXT_KEY);
    const c = change(0n, 72);
    const id = await approved(sim, pureCircuits.payKeyPayload(commitment), c, [A, B]);
    const other = { ...sim.applying(A, c), payKeys: { '0': PAY_RECORD_KEY, '1': shaped(4) } };
    await expect(sim.as(other).rotateCompanyKeys(commitment, id)).rejects.toThrow(/does not hold the new pay key/);
    const unshaped = new Uint8Array(32).fill(5);
    const u = change(0n, 73);
    const uc = pureCircuits.payKeyCommitmentOf(unshaped);
    const uid = await approved(sim, pureCircuits.payKeyPayload(uc), u, [A, B]);
    const holder = { ...sim.applying(A, u), payKeys: { '0': PAY_RECORD_KEY, '1': unshaped } };
    await expect(sim.as(holder).rotateCompanyKeys(uc, uid)).rejects.toThrow(/not one a company can use/);
    expect(sim.payKeyEpoch(1n)).toBeUndefined();
  });

  it('nothing changes the key without an approved proposal for it', async () => {
    /* RED WHEN a new epoch is written without an approved proposal for its commitment. */
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    const commitment = pureCircuits.payKeyCommitmentOf(NEXT_KEY);
    const holder = { ...A, payKeys: { '0': PAY_RECORD_KEY, '1': NEXT_KEY } };
    await expect(sim.as(holder).rotateCompanyKeys(commitment, new Uint8Array(32).fill(6))).rejects.toThrow(
      /no open proposal/
    );
    /* RED WHEN an approved proposal for another key carries this one. */
    const keys = { '0': PAY_RECORD_KEY, '1': NEXT_KEY, '2': NEXT_KEY };
    const o = change(0n, 77);
    const otherKey = pureCircuits.payKeyCommitmentOf(shaped(4));
    const forOther = await approved(sim, pureCircuits.payKeyPayload(otherKey), o, [A, B]);
    const other = { ...sim.applying(A, o), payKeys: keys };
    await expect(sim.as(other).rotateCompanyKeys(commitment, forOther)).rejects.toThrow(/not for this pay key/);
    expect(sim.payKeyEpoch(1n)).toBeUndefined();
    /* RED WHEN a proposal once carried stays open, so its approval writes a second new epoch. */
    const c = change(0n, 78);
    const id = await approved(sim, pureCircuits.payKeyPayload(commitment), c, [A, B]);
    const carrier = { ...sim.applying(A, c), payKeys: keys };
    await sim.as(carrier).rotateCompanyKeys(commitment, id);
    await expect(sim.as(carrier).rotateCompanyKeys(commitment, id)).rejects.toThrow(/no open proposal/);
    expect(sim.payKeyEpoch(2n)).toBeUndefined();
  });
});

describe('a seat that leaves takes its sealing key and the wraps sealed to it', () => {
  it('A REMOVED SEAT: its sealing key and every wrap to it are gone', async () => {
    /* RED WHEN a removed seat's sealing key or the wraps to it stay on the chain. */
    const sim = await published([A, B, C]);
    const leafC = sim.leafOf(C);
    await sim.as(A).sealToSeat({ recipient: leafC, wrap: wrap(1) });
    const id = await approved(sim, removalPayloadFor(leafC), change(0n, 74), [A, B]);
    await sim.as(sim.applying(A, change(0n, 74))).removeSigner(leafC, id);
    expect(sim.sealingKeyOf(leafC)).toBeUndefined();
    expect(sim.wrapsTo(leafC).size).toBe(0);
    expect(sim.sealingKeyOf(sim.leafOf(B))).toEqual(AN_INVITEES_SEALING_KEY);
  });

  it('A RESEATED SEAT: the old leaf takes its sealing key and wraps with it; the new leaf publishes its own', async () => {
    /* RED WHEN a reseated seat's old leaf keeps its sealing key or the wraps to it, or the reseat names a key. */
    const sim = await published([A, B, C]);
    const old = sim.leafOf(C);
    await sim.as(A).sealToSeat({ recipient: old, wrap: wrap(1) });
    const next = sim.leafOf(privateStateFor(4));
    const c = change(0n, 75);
    const id = await approved(sim, pureCircuits.reseatPayload(old, next, A_RETIREMENT), c, [A, B]);
    await sim.as(sim.applying(A, c)).reseatSigner(old, next, id);
    expect(sim.sealingKeyOf(old)).toBeUndefined();
    expect(sim.wrapsTo(old).size).toBe(0);
    expect(sim.sealingKeyOf(next)).toBeUndefined();
    await sim.as(privateStateFor(4)).sealToSeat({ sealingKey: sealingKey(4) });
    expect(sim.sealingKeyOf(next)).toEqual(sealingKey(4));
  });
});

describe('a sealing key or a wrap ending in a zero byte is kept whole', () => {
  it('A KEY ENDING IN 0x00, published by sealToSeat, reads back whole on the device', async () => {
    /* RED WHEN the chain refuses or shortens a sealing key whose last byte is zero. */
    const sim = await AccountSimulator.create(A);
    await sim.as(A).sealToSeat({ sealingKey: KEY_ENDING_IN_ZERO });
    expect(publishedOn(sim, sim.leafOf(A))).toBe(toHex(KEY_ENDING_IN_ZERO));
  });

  it('A KEY ENDING IN 0x00, published by seatInvited, reads back whole on the device', async () => {
    /* RED WHEN the chain refuses or shortens an invitee's sealing key whose last byte is zero. */
    const sim = await AccountSimulator.create(A);
    const c = change(0n, 76);
    const invite = invitedAddressFor(B);
    const id = await approved(sim, invitePayloadFor(B, invite), c, [A]);
    await sim.seatInvited(id, { ...B, invite, proposalSalt: c.salt }, false, 0n, KEY_ENDING_IN_ZERO);
    expect(publishedOn(sim, sim.leafOf(B))).toBe(toHex(KEY_ENDING_IN_ZERO));
  });

  it('A WRAP ENDING IN 0x00 is kept by sealToSeat and opened by its recipient to the pay key', async () => {
    /* RED WHEN the chain refuses or shortens a wrap whose last byte is zero, so its recipient opens nothing. */
    const sim = await AccountSimulator.create(A);
    const leaf = sim.leafOf(A);
    const account = sim.address.toLowerCase();
    const sealedTo = (key: Uint8Array) =>
      sealPayKeyTo({ account, seat: toHex(leaf), key: toHex(PAY_RECORD_KEY), sealingKey: key });
    const own = firstPairWhere((p) => sealedTo(p.publicKey).at(-1) === 0);
    await sim.as(A).sealToSeat({ sealingKey: own.publicKey, recipient: leaf, wrap: sealedTo(own.publicKey) });
    const read = payKeyWrapsIn(sim.ledger);
    const opened = await ownPayKeyIn(
      ownWrapsIn(read, toHex(leaf)),
      read.newest!.commitment,
      payKeyOpenerOf(own.secretKey, { account: account as Hex, leaf: toHex(leaf) }),
      pureCircuits.payKeyCommitmentOf
    );
    expect(opened).toEqual(toHex(PAY_RECORD_KEY));
  });

  it("A WRAP WHOSE CELLS ARE NOT ZERO PAST IT is passed over, and the seat still opens another writer's wrap", async () => {
    /* RED WHEN one writer's wrap with bytes past its end stops a device reading every other wrap to that seat. */
    const sim = await AccountSimulator.create(A);
    const leaf = sim.leafOf(A);
    const account = sim.address.toLowerCase();
    const own = sealingKeyPairOf(new Uint8Array(32).fill(7));
    const wrapOf = toHex(PAY_RECORD_KEY);
    const sealed = sealPayKeyTo({ account, seat: toHex(leaf), key: wrapOf, sealingKey: own.publicKey });
    await sim.as(A).sealToSeat({ sealingKey: own.publicKey, recipient: leaf, wrap: sealed });
    const padded = cellsOf(sealed, SEALED_KEY_BYTES);
    padded[padded.length - 1]![31] = 1;
    const l = sim.ledger;
    const inner = () => [
      ...l.seatWraps.lookup(leaf),
      [new Uint8Array(32).fill(9), padded] as [Uint8Array, Uint8Array[]]
    ];
    const seatWraps = {
      ...l.seatWraps,
      member: (k: Uint8Array) => l.seatWraps.member(k),
      lookup: (k: Uint8Array) => ({
        ...l.seatWraps.lookup(k),
        [Symbol.iterator]: () => (toHex(k) === toHex(leaf) ? inner() : [...l.seatWraps.lookup(k)])[Symbol.iterator]()
      })
    };
    const read = payKeyWrapsIn({ ...l, seatWraps } as typeof l);
    expect(read.seats.find((s) => s.leaf === toHex(leaf))?.wraps).toEqual([toHex(sealed)]);
    expect(
      await ownPayKeyIn(
        ownWrapsIn(read, toHex(leaf)),
        read.newest!.commitment,
        payKeyOpenerOf(own.secretKey, { account: account as Hex, leaf: toHex(leaf) }),
        pureCircuits.payKeyCommitmentOf
      )
    ).toEqual(wrapOf);
  });
});
