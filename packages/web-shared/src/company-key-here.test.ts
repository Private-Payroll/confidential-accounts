/** The company's key at every epoch, and its change after a signer leaves, on each signer's own device (`companyKeyHere`, `rotateTheCompanyKeyHere`): over a directory double, and for one removal over real HTTP. */
import { readFileSync } from 'node:fs';

import { describe, expect, it, vi } from 'vitest';

import { companyKeyOfPayKey, sealedPrevious } from '../../../src/core/company-key.js';
import { type Hex, newSymmetricKey } from '../../../src/core/crypto.js';
import { signRunFiling } from '../../../src/core/run-filing.js';
import { inboxPublicKey, sealToInbox } from '../../../src/core/sealed-records.js';
import { sealRecord } from '../../../src/core/sealed-records.js';
import { newNonceSecret } from '../../../src/midnight/company-nonce-secret.js';
import { applyFiling } from '../../../src/midnight/directory-filing-applied.js';
import type * as OnChainSeal from '../../../src/midnight/on-chain-seal.js';
import { payKeyCommitmentOf } from '../../../src/midnight/pay-key-commitment.js';
import { recordKeyOf, runEntry } from '../../../src/midnight/record-manifest.js';
import { NO_RETIREMENT } from '../../../src/midnight/retirement-digest.js';
import { asAMember, type DirectoryFiling, type RotateChange } from '../../../src/midnight/seat-directory.js';
import { fileDatabase } from '../../../src/server/a-company-of-two-seats.test-support.js';
import {
  aCompanyWhoseSignersChange,
  ADA as ADA_SEAT,
  BO as BO_SEAT,
  CO,
  companyKeyDoorsOf,
  CY as CY_SEAT,
  deviceOf,
  events,
  KEY,
  seatsOnTheChain,
  store
} from '../../../src/server/a-company-whose-signers-change-on-the-chain.test-support.js';
import { recordsHereServing } from '../../../src/testing/a-device-reads-only-what-a-test-serves.js';
import { theMembersScope } from '../../../src/testing/scopes-through-their-checks.js';
import {
  answerDigestOf,
  CompanyKeyBeingChanged,
  companyKeyHere,
  CompanyKeyNotBelieved,
  CompanyKeyNotHeld,
  CompanyKeyNotOpened,
  removalWaitsHere,
  type RotationDoors,
  type SealedAnswer
} from './company-key-here.js';
import {
  ACC,
  ACCOUNT,
  ADA,
  aRotation,
  aWorld,
  BO,
  byEpoch,
  CY,
  DEE,
  deviceOn,
  KEY0,
  LABEL,
  newestRotation,
  openedBy,
  PAY0,
  type Person,
  rotated,
  rotationIn,
  VI,
  type World
} from './company-key-here.test-support.js';
import { rotateTheCompanyKeyHere } from './company-key-sealed.js';
import { keysInTheFilings } from './company-keys-in-the-filings.js';
import { keptRunHere } from './run-rebuilt-here.js';
import { removeSignerOnDevice } from './signer-removed-on-device.js';
import type { DirectoryHere } from './vault-page-doors.js';

/* One stand-in a case may set, passing through to the real seal when unset: the pay key a rotation seals for a seat. */
const stand = vi.hoisted(() => ({ sealed: null as null | ((seat: string, key: string) => string) }));
vi.mock('../../../src/midnight/on-chain-seal.js', async (real) => {
  const actual = await real<typeof OnChainSeal>();
  return {
    ...actual,
    sealPayKeyTo: (input: Parameters<typeof actual.sealPayKeyTo>[0]) =>
      actual.sealPayKeyTo({ ...input, key: (stand.sealed?.(input.seat, input.key) ?? input.key) as Hex })
  };
});

/** The company's directory as it is filed now, read in the scope its founding seat's check makes. */
const directoryFilingsNow = async () =>
  store()
    .at(await theMembersScope(fileDatabase(), ADA_SEAT.person, CO))
    .read((r) => r.directoryFilingsOf());

describe("the company's key on this device", () => {
  it("a company never rotated reads its key at epoch 0 from the seat's served copy", async () => {
    const w = aWorld([ADA, BO]);
    const ada = deviceOn(w, ADA, { released: null });
    const key = await ada.key();
    /* RED WHEN: a company never rotated takes its key from anywhere but this seat's served copy, or at an epoch other than 0. */
    expect({ epoch: key.epoch, newest: key.newest, key: key.key, at0: key.keyAt(0), sealing: key.sealing() }).toEqual({
      epoch: 0,
      newest: 0,
      key: KEY0,
      at0: KEY0,
      sealing: { key: KEY0, epoch: 0 }
    });
    /* RED WHEN: the wallet is asked for a key a company never rotated does not need. */
    expect(ada.asked.wallet).toBe(0);
  });

  it('a staying seat opens the newest key from its own copy and every older one through the keys it replaced', async () => {
    const w = aWorld([ADA, BO, CY, DEE]);
    w.retire(CY);
    expect((await deviceOn(w, ADA).rotate()).state).toBe('rotated');
    w.retire(DEE);
    expect((await deviceOn(w, BO).rotate()).state).toBe('rotated');
    const key = await deviceOn(w, ADA).key();
    /* RED WHEN: the keys a rotation replaced are not walked back to epoch 0, or epoch 0's key is not the company's first. */
    expect([key.epoch, key.newest, key.keyAt(0)]).toEqual([2, 2, KEY0]);
    expect(new Set([key.keyAt(0), key.keyAt(1), key.keyAt(2)]).size).toBe(3);
    expect(key.key).toBe(key.keyAt(2));
    /* RED WHEN: a seed is not opened under its own epoch's key. */
    expect(rotated(key).map(([e]) => e)).toEqual([1, 2]);
    expect(key.sealing()).toEqual({ key: key.keyAt(2), epoch: 2 });
  });

  it('a read grant taken away pauses sealing until the key is repaired: a new key for the same seats, the seed kept, after no retirement', async () => {
    const w = aWorld([ADA, BO]);
    const taken = { revoked: 0 };
    /* RED WHEN: a device seals on under the key a reader whose grant was taken away still holds. */
    expect((await deviceOn(w, ADA, taken).key()).notSealing).toMatch(
      /a read grant was taken away.*The next action a signer who stays makes in their wallet changes it first/su
    );
    await expect((async () => (await deviceOn(w, ADA, taken).key()).sealing())()).rejects.toBeInstanceOf(
      CompanyKeyBeingChanged
    );
    /* RED WHEN: no change of the key is filed for a taking-away, so the pause never clears. */
    expect(await deviceOn(w, BO, taken).rotate()).toMatchObject({ state: 'rotated', epoch: 1 });
    const repair = rotationIn(w.filings.at(-1)!);
    expect([repair.repairs, repair.after]).toEqual([0, 0]);
    const after = await deviceOn(w, ADA, taken).key();
    expect([after.epoch, after.notSealing]).toEqual([1, null]);
    /* RED WHEN: the pause clears though the grants could not be read, so a taking-away could be missed. */
    expect((await deviceOn(w, ADA, { revoked: new Error('the service did not answer') }).key()).notSealing).toMatch(
      /read grants could not be read/u
    );
    expect(await deviceOn(w, ADA, { revoked: new Error('the service did not answer') }).rotate()).toMatchObject({
      state: 'waits'
    });
  });

  it('a change of the key reads who is leaving once, and the read grants only when no removal is owed a change', async () => {
    const counting = (w: World, p: Person) => {
      const asked = { leaving: 0, revoked: 0 };
      const { doors } = deviceOn(w, p);
      const counted: RotationDoors = {
        ...doors,
        leaving: async () => {
          asked.leaving += 1;
          return new Set<string>();
        },
        revoked: async () => {
          asked.revoked += 1;
          return 0;
        }
      };
      return {
        asked,
        rotate: (leaf?: Person) => rotateTheCompanyKeyHere(counted, leaf === undefined ? {} : { leaf: leaf.seat })
      };
    };
    const repaired = counting(aWorld([ADA, BO]), BO);
    expect(await repaired.rotate()).toMatchObject({ state: 'rotated', epoch: 1 });
    /*
     * RED WHEN: the waits a change of the key shares are asked again once a read grant taken away is found, doubling the
     * chain's reads. The read grants are read twice: once by the wait, once by the key's own read of whether sealing pauses.
     */
    expect(repaired.asked).toEqual({ leaving: 1, revoked: 2 });
    const removal = aWorld([ADA, BO, CY]);
    removal.retire(CY);
    const afterRemoval = counting(removal, ADA);
    expect(await afterRemoval.rotate(CY)).toMatchObject({ state: 'rotated', epoch: 1 });
    /* RED WHEN: a change a removal is owed waits on the read grants, which it clears anyway: only the key's own read asks them. */
    expect(afterRemoval.asked).toEqual({ leaving: 1, revoked: 1 });
  });

  it('a seat seated after a rotation believes its served copy only when it matches the key check', async () => {
    const w = aWorld([ADA, BO, CY]);
    w.retire(CY);
    await deviceOn(w, ADA).rotate();
    const k1 = (await deviceOn(w, ADA).key()).key;
    w.seat(DEE);
    const given = await deviceOn(w, DEE, { served: k1 }).key();
    /* RED WHEN: a seat with no copy in the newest rotation does not take its served copy at that epoch when it matches. */
    expect([given.epoch, given.keyAt(0)]).toEqual([1, KEY0]);
    const forged = await deviceOn(w, DEE, { served: newSymmetricKey() }).key();
    /* RED WHEN: a served copy is believed at the newest epoch unchecked. */
    expect(forged.epoch).toBe(0);
    expect(() => forged.keyAt(1)).toThrow(CompanyKeyNotHeld);
    expect(() => forged.sealing()).toThrow(CompanyKeyBeingChanged);
  });

  it('a rotation filed and not anchored gives no new key', async () => {
    const w = aWorld([ADA, BO, CY]);
    w.retire(CY);
    w.anchorsNot();
    expect(await deviceOn(w, ADA).rotate()).toMatchObject({ state: 'filed-not-anchored', epoch: 1 });
    const key = await deviceOn(w, ADA).key();
    /* RED WHEN: a rotation the anchor does not hold counts. */
    expect([key.epoch, key.newest, key.key]).toEqual([0, 0, KEY0]);
  });

  it('nothing is sealed while a retirement is anchored above the newest rotation and its leaf is off the chain, and every key still opens', async () => {
    const w = aWorld([ADA, BO, CY, DEE]);
    w.retire(CY);
    await deviceOn(w, ADA).rotate();
    w.retire(DEE);
    const key = await deviceOn(w, BO).key();
    /* RED WHEN: sealing goes on under a key the leaver held once their removal is carried out and anchored. */
    expect(() => key.sealing()).toThrow(CompanyKeyBeingChanged);
    expect(key.notSealing).toMatch(/being changed/u);
    /* RED WHEN: the pause says opening the company changes the key, when it is the next action a staying signer makes in their wallet that does. */
    expect(key.notSealing).toMatch(/next action a signer who stays makes in their wallet changes it first/u);
    /* RED WHEN: the pause stops reading as well as sealing. */
    expect([key.epoch, key.keyAt(0)]).toEqual([1, KEY0]);
    await deviceOn(w, BO).rotate();
    /* RED WHEN: the pause outlives the rotation that follows the retirement. */
    expect((await deviceOn(w, BO).key()).sealing().epoch).toBe(2);
  });

  it("the pause says why this device's own try to change the key did not", async () => {
    const w = aWorld([ADA, BO, CY]);
    w.retire(CY);
    const ada = deviceOn(w, ADA, { leaving: new Error('the chain could not be read') });
    expect(await ada.rotate()).toMatchObject({ state: 'waits' });
    /* RED WHEN: the pause tells a staying signer that opening the company changes the key, when this device's try waits. */
    await expect((async () => (await ada.key()).sealing())()).rejects.toThrow(
      /tried to change it and could not yet: the chain could not be read/u
    );
  });

  it('a retirement whose leaf the chain still holds does not pause sealing', async () => {
    const w = aWorld([ADA, BO, CY]);
    w.retire(CY, false);
    const key = await deviceOn(w, ADA).key();
    /* RED WHEN: the pause starts at the retirement alone, before the chain takes the leaf off. */
    expect(key.sealing()).toEqual({ key: KEY0, epoch: 0 });
    /* RED WHEN: a rotation waits on a retired seat the chain still holds once its retirement is anchored, while the seats that stay can approve without it. */
    expect(await deviceOn(w, ADA).rotate()).toMatchObject({ state: 'rotated', epoch: 1 });
    /* RED WHEN: the retired seat the chain still holds gets a copy of the new key. */
    expect(
      newestRotation(w)
        .wraps.map((x) => x.seat)
        .sort()
    ).toEqual([ADA.seat, BO.seat].sort());
  });

  it('a company where every signer must approve waits while the chain still holds a retired seat', async () => {
    const w = aWorld([ADA, BO, CY], { approvals: 3, seatBar: 3 });
    w.retire(CY, false);
    /* RED WHEN: the key changes while the seats that stay cannot meet the approvals the chain needs, so the retired seat, holding no new key, could never approve a proposal sealed under it. */
    expect(await deviceOn(w, ADA).rotate()).toMatchObject({
      state: 'waits',
      why: expect.stringMatching(/chain still holds a retired seat/u)
    });
    expect(w.filed).toEqual([]);
    const bar = aWorld([ADA, BO, CY], { approvals: 1, seatBar: 3 });
    bar.retire(CY, false);
    /* RED WHEN: only the account threshold is counted, not the higher seat bar. */
    expect(await deviceOn(bar, ADA).rotate()).toMatchObject({ state: 'waits' });
  });

  it("a device that cannot read the company's directory with the chain's seats changes no key, files nothing and says why", async () => {
    const w = aWorld([ADA, BO, CY]);
    w.retire(CY);
    const d = deviceOn(w, ADA);
    const unread = {
      ...d.doors,
      records: {
        directory: async () => {
          throw new Error('the chain could not be read');
        }
      }
    };
    /* RED WHEN: a read of the directory and the chain's seats that fails is answered as nothing to change, or the change goes ahead without it. */
    await expect(rotateTheCompanyKeyHere(unread, { leaf: CY.seat })).rejects.toThrow(/the chain could not be read/u);
    expect(w.filed).toEqual([]);
    /* Its control: the same device, reading them, changes the key. */
    expect(await d.rotate(CY)).toMatchObject({ state: 'rotated', epoch: 1 });
  });

  it('a pause begun by an earlier leaver ends with a rotation while a later retired seat is still on the chain', async () => {
    const w = aWorld([ADA, BO, CY, DEE]);
    w.retire(CY);
    expect((await deviceOn(w, ADA).key()).notSealing).not.toBeNull();
    w.retire(DEE, false);
    /* RED WHEN: the pause the first leaver began waits for the later retired seat to leave the chain. */
    expect(await deviceOn(w, ADA).rotate()).toMatchObject({ state: 'rotated', epoch: 1 });
    expect(
      newestRotation(w)
        .wraps.map((x) => x.seat)
        .sort()
    ).toEqual([ADA.seat, BO.seat].sort());
    /* RED WHEN: sealing stays paused after the rotation that follows both retirements. */
    expect((await deviceOn(w, ADA).key()).notSealing).toBeNull();
    w.chain.delete(DEE.seat);
    /* RED WHEN: the key is changed again when the retired seat finally leaves the chain. */
    expect(await deviceOn(w, BO).rotate()).toEqual({ state: 'not-needed' });
    expect((await deviceOn(w, ADA).key()).notSealing).toBeNull();
  });

  it('a rotation waits while the chain holds a seat the directory has no entry for', async () => {
    const w = aWorld([ADA, BO, CY], { onlyOnTheChain: [DEE] });
    w.retire(CY);
    /* RED WHEN: a rotation leaves a seat the chain holds without a copy of the new key because its entry is not yet believed. */
    expect(await deviceOn(w, ADA).rotate()).toMatchObject({
      state: 'waits',
      why: expect.stringMatching(/no entry for yet/u)
    });
    expect(w.filed).toEqual([]);
  });

  it('a rotation does not wait on a seat the chain holds that the roster never admitted', async () => {
    const w = aWorld([ADA, BO, CY], { onlyOnTheChain: [DEE] });
    w.retire(CY);
    /* RED WHEN: a seat seated on the chain and never admitted, which holds no key, makes every rotation wait. */
    expect(await deviceOn(w, ADA, { admitted: new Set([ADA.seat, BO.seat, CY.seat]) }).rotate()).toMatchObject({
      state: 'rotated',
      epoch: 1
    });
  });

  it('a rotation still waits on a seat with no entry the roster admitted, and while the roster cannot be read', async () => {
    const w = aWorld([ADA, BO, CY], { onlyOnTheChain: [DEE] });
    w.retire(CY);
    /* RED WHEN: an admitted seat that holds the old key and has not yet filed its entry is left without the new key. */
    expect(await deviceOn(w, ADA, { admitted: new Set([ADA.seat, BO.seat, DEE.seat]) }).rotate()).toMatchObject({
      state: 'waits',
      why: expect.stringMatching(/no entry for yet/u)
    });
    /* RED WHEN: a roster that could not be read is taken as admitting nobody. */
    expect(await deviceOn(w, ADA, { admitted: new Error('the roster was not served') }).rotate()).toMatchObject({
      state: 'waits',
      why: expect.stringMatching(/could not be read/u)
    });
    expect(w.filed).toEqual([]);
  });

  it('A ROTATION OWED A RETIREMENT DOES NOT WAIT FOR A SEAT THE CHAIN REMOVED TO BE RETIRED, AND GIVES IT NO COPY', async () => {
    const w = aWorld([ADA, BO, CY, DEE]);
    w.retire(CY);
    w.removedOnChain(DEE, 'de'.repeat(32));
    /* RED WHEN: the change waits for a retirement the removed seat's leaver may never file. */
    expect(await deviceOn(w, ADA).rotate()).toMatchObject({ state: 'rotated', epoch: 1 });
    /* RED WHEN: a copy of the new key goes to a seat the chain removed before its retirement is anchored. */
    expect(
      newestRotation(w)
        .wraps.map((x) => x.seat)
        .sort()
    ).toEqual([ADA.seat, BO.seat].sort());
  });

  it('A SEAT THE CHAIN REMOVED WITH NO RETIREMENT FILED OWES ONE REPAIR OF THE KEY, AND ITS LATER RETIREMENT ONE CHANGE MORE', async () => {
    const w = aWorld([ADA, BO, CY, DEE]);
    w.retire(CY);
    await deviceOn(w, ADA).rotate();
    w.removedOnChain(DEE, NO_RETIREMENT);
    /* RED WHEN: nothing is owed for a seat the chain removed while no retirement of it is filed. */
    expect(await deviceOn(w, BO).rotate()).toMatchObject({ state: 'rotated', epoch: 2 });
    expect(w.dir.rotations?.at(-1)).toMatchObject({ epoch: 2, repairs: 1 });
    /* RED WHEN: the repair gives the removed seat a copy of the key that replaces the one it held. */
    expect(
      newestRotation(w)
        .wraps.map((x) => x.seat)
        .sort()
    ).toEqual([ADA.seat, BO.seat].sort());
    /* RED WHEN: the same chain fact owes a repair again at every later try, once the key that left the seat out is in force. */
    expect(await deviceOn(w, ADA).rotate()).toEqual({ state: 'not-needed' });
    await w.file({ kind: 'retire', seat: DEE.seat, threshold: 1 }, w.dir.version + 1);
    /* RED WHEN: the retirement filed later owes no change of its own. */
    expect(await deviceOn(w, ADA).rotate()).toMatchObject({ state: 'rotated', epoch: 3 });
  });

  it('A SEAT THE CHAIN REMOVED BEFORE ANY CHANGE OF THE KEY, OR SEATED AFTER THE NEWEST, IS REACHED BY THE KEY IN FORCE AND OWES A REPAIR', async () => {
    const w = aWorld([ADA, BO, CY]);
    w.removedOnChain(CY, NO_RETIREMENT);
    /* RED WHEN: a removed seat that holds the first key, which no change has replaced, owes nothing. */
    expect(await deviceOn(w, ADA).rotate()).toMatchObject({ state: 'rotated', epoch: 1 });
    expect(w.dir.rotations?.at(-1)).toMatchObject({ repairs: 0 });
    w.seat(DEE);
    w.removedOnChain(DEE, NO_RETIREMENT);
    /* RED WHEN: a seat entered after the newest change, so seated under its key, is taken as never reached by it. */
    expect(await deviceOn(w, ADA).rotate()).toMatchObject({ state: 'rotated', epoch: 2 });
    expect(await deviceOn(w, ADA).rotate()).toEqual({ state: 'not-needed' });
  });

  it('A SEAT OFF THE CHAIN WHOSE REMOVAL THE CHAIN NEVER RECORDED HOLDS NO CHANGE OF THE KEY UP AND GETS NO COPY OF IT', async () => {
    const w = aWorld([ADA, BO, CY, DEE]);
    w.retire(CY);
    w.chain.delete(DEE.seat);
    /* RED WHEN: a seat off the chain with no removal recorded, so no retirement to file, holds every later change of the key off. */
    expect(await deviceOn(w, ADA).rotate()).toMatchObject({ state: 'rotated', epoch: 1 });
    /* RED WHEN: the person off the chain is given a copy of the new key. */
    expect(
      newestRotation(w)
        .wraps.map((x) => x.seat)
        .sort()
    ).toEqual([ADA.seat, BO.seat].sort());
  });

  it('SEALING PAUSES WHILE A SEAT THE CHAIN REMOVED WITH NO RETIREMENT FILED HOLDS THE KEY IN FORCE, AND RESUMES ONCE THE REPAIR LEAVES IT OUT', async () => {
    const w = aWorld([ADA, BO, CY, DEE]);
    w.retire(CY);
    await deviceOn(w, ADA).rotate();
    w.removedOnChain(DEE, NO_RETIREMENT);
    const held = await deviceOn(w, BO).key();
    /* RED WHEN: sealing goes on under a key a seat the chain removed still holds, before the repair that leaves it out. */
    expect(() => held.sealing()).toThrow(CompanyKeyBeingChanged);
    expect(held.notSealing).toMatch(/being changed/u);
    expect(await deviceOn(w, BO).rotate()).toMatchObject({ state: 'rotated', epoch: 2 });
    /* RED WHEN: the pause outlives the repair that left the removed seat out, though no retirement is ever filed. */
    expect((await deviceOn(w, BO).key()).sealing().epoch).toBe(2);
  });

  it('A SEAT THE CHAIN REMOVED WITH NO RETIREMENT WHILE A REPAIR GAVE IT THE KEY IN FORCE OWES A CHANGE OF THE KEY, AND SEALING PAUSES ONCE ITS EMPTY RETIREMENT IS ANCHORED', async () => {
    const w = aWorld([ADA, BO, CY, DEE]);
    w.retire(CY);
    await deviceOn(w, ADA).rotate();
    expect(await rotateTheCompanyKeyHere(deviceOn(w, ADA).doors, { repair: true })).toMatchObject({ state: 'rotated' });
    expect(newestRotation(w).wraps.map((x) => x.seat)).toContain(DEE.seat);
    w.removedOnChain(DEE, NO_RETIREMENT);
    /* RED WHEN: the directory refuses the empty retirement a staying device files for that seat, so no change is owed. */
    await w.file({ kind: 'retire', seat: DEE.seat, threshold: 1 }, w.dir.version + 1);
    /* RED WHEN: sealing goes on under the key the removed seat holds once its retirement is anchored. */
    expect((await deviceOn(w, BO).key()).notSealing).toMatch(/being changed/u);
    expect(await deviceOn(w, BO).rotate()).toMatchObject({ state: 'rotated', epoch: 3 });
    /* RED WHEN: the removed seat is given a copy of the key that replaces the one it held. */
    expect(
      newestRotation(w)
        .wraps.map((x) => x.seat)
        .sort()
    ).toEqual([ADA.seat, BO.seat].sort());
  });

  it('A RETIREMENT UNDER NO RECORDED RETIREMENT IS REFUSED WHILE THE ACCOUNT HOLDS THE SEAT, WITH A STATEMENT, OR WITH NO HOLDERS TO JUDGE BY', async () => {
    const w = aWorld([ADA, BO, CY]);
    w.removedOnChain(CY, NO_RETIREMENT);
    const empty = { kind: 'retire' as const, seat: CY.seat, threshold: 1 };
    const refused = { code: 'retirement-not-carried' };
    w.chain.add(CY.seat);
    /* RED WHEN: a mark left from an earlier removal retires a seat the account holds again. */
    await expect(w.file(empty, w.dir.version + 1)).rejects.toMatchObject({ code: 'seat-still-held' });
    w.chain.delete(CY.seat);
    const statement = { recordsKey: 'ab'.repeat(32), seat: CY.seat, signature: 'cd'.repeat(64) };
    /* RED WHEN: a retirement under no recorded retirement keeps a records-key statement of the seat. */
    await expect(w.file({ ...empty, statement }, w.dir.version + 1)).rejects.toMatchObject(refused);
    const judge = asAMember(
      () => null,
      () => null,
      ADA.seat,
      () => NO_RETIREMENT
    );
    const filing = { company: ACC, version: w.dir.version + 1, change: empty };
    /* RED WHEN: a seat is retired under no recorded retirement while nothing says who holds the account. */
    expect(() => applyFiling(w.dir, filing, { label: LABEL, account: ACCOUNT, chain: null, judge })).toThrow(
      /no removal the company's account carried names that retirement/u
    );
    await w.file(empty, w.dir.version + 1);
    expect(w.dir.seats.find((x) => x.seat === CY.seat)!.retired).toBe(true);
  });

  it('two devices rotating at once leave one rotation, and the one that lost files nothing more', async () => {
    const w = aWorld([ADA, BO, CY]);
    w.retire(CY);
    const bo = deviceOn(w, BO);
    const ada = deviceOn(w, ADA);
    /* Bo's device has built its change when Ada's files hers. */
    const late = {
      ...bo.doors,
      file: async (change: RotateChange, signedFor: number) => {
        await ada.rotate();
        return w.file(change, signedFor);
      }
    };
    expect(await rotateTheCompanyKeyHere(late)).toEqual({ state: 'rotated-elsewhere', epoch: 1 });
    /* RED WHEN: the device that lost the race files its change again at the next version. */
    expect(w.filed).toEqual(['rotate 5', 'rotate 5']);
    expect(w.dir.rotations?.map((r) => r.epoch)).toEqual([1]);
    expect((await bo.key()).epoch).toBe(1);
  });

  it('the rotation names every waiting request and handover this device opened, and no other', async () => {
    const w = aWorld([ADA, BO, CY]);
    w.retire(CY);
    const inbox = inboxPublicKey(KEY0, ACC);
    const request = sealToInbox({ name: 'joiner' }, inbox) as SealedAnswer;
    const handover = sealToInbox({ parts: { kind: 'payee' } }, inbox) as SealedAnswer;
    const elsewhere = sealToInbox({ name: 'other' }, inboxPublicKey(newSymmetricKey(), ACC)) as SealedAnswer;
    await deviceOn(w, ADA, { waiting: [request, elsewhere, handover, request] }).rotate();
    /* RED WHEN: one digest of a waiting answer this device opened is left out, or one it could not open is named. */
    expect(newestRotation(w).waiting).toEqual([answerDigestOf(request), answerDigestOf(handover)]);
    /* RED WHEN: the answers a rotation named are held under the new key's epoch rather than the epoch of the inbox they were sealed to. */
    const keys = await deviceOn(w, BO).key();
    expect([...keys.answered.keys()]).toEqual([0]);
    expect([...keys.answered.get(0)!].sort()).toEqual([answerDigestOf(request), answerDigestOf(handover)].sort());
  });

  it("each rotation's payout seed is derived from its own pay key, at the rotation's own epoch", async () => {
    const w = aWorld([ADA, BO, CY]);
    w.retire(CY);
    await deviceOn(w, ADA).rotate();
    const change = newestRotation(w);
    const key = await deviceOn(w, BO).key();
    const payKey = openedBy(
      BO,
      change.wraps.find((x) => x.seat === BO.seat)!
    )!;
    /* RED WHEN: the seed is not the one its epoch's pay key derives, or is at another epoch than its rotation. */
    expect(rotated(key)).toEqual([[1, payKey]]);
    expect(byEpoch(key)).toEqual([
      [0, PAY0],
      [1, payKey]
    ]);
    /* RED WHEN: the pay keys are held by an epoch number, which a run's chain epoch could be taken for. */
    expect(key.payKeys.get(payKeyCommitmentOf(payKey))).toBe(payKey);
    expect(key.payKeys.get(payKeyCommitmentOf(PAY0))).toBe(PAY0);
    expect(key.payKey).toBe(payKey);
  });

  it('a rotation whose key is one an earlier epoch had is not believed, and every key below it still opens', async () => {
    const w = aWorld([ADA, BO, CY, DEE]);
    w.retire(CY);
    await deviceOn(w, ADA).rotate();
    const k1 = await deviceOn(w, ADA).key();
    w.retire(DEE);
    await aRotation(w, BO, { key: PAY0, previous: k1.payKey! });
    const ada = await deviceOn(w, ADA).key();
    /* RED WHEN: a rotation back to a key the leaver held is believed, so something new would be sealed under it. */
    expect([ada.epoch, ada.newest, ada.key, ada.keyAt(0)]).toEqual([1, 2, k1.key, KEY0]);
    expect(() => ada.keyAt(2)).toThrow(CompanyKeyNotHeld);
    expect(() => ada.sealing()).toThrow(/its key is one an earlier epoch had/u);
  });

  it('a seat that may not file a proposal files no rotation', async () => {
    const w = aWorld([ADA, BO, CY, VI]);
    w.retire(CY);
    /* RED WHEN: a limited seat's device changes the company's key. */
    expect(await deviceOn(w, VI).rotate()).toMatchObject({
      state: 'not-this-seat',
      why: expect.stringMatching(/files no proposal/u)
    });
    expect(w.filed).toEqual([]);
  });

  it("the leaving seat's device and a retired seat's device never rotate", async () => {
    const w = aWorld([ADA, BO, CY]);
    w.retire(CY);
    /* RED WHEN: a retired seat's device, or the device of the seat named as leaving, files a change of the key. */
    expect(await deviceOn(w, CY).rotate()).toMatchObject({ state: 'not-this-seat' });
    expect(await deviceOn(w, BO).rotate(BO)).toMatchObject({
      state: 'not-this-seat',
      why: expect.stringMatching(/the one leaving/u)
    });
    expect(w.filed).toEqual([]);
  });

  it('a tab holding no released key asks the wallet once and, when the person declines, rotates nothing and says so', async () => {
    const w = aWorld([ADA, BO, CY]);
    w.retire(CY);
    const declined = deviceOn(w, ADA, { released: null, wallet: null });
    const out = await declined.rotate();
    /* RED WHEN: the change is filed without the wallet's key, or the wallet is asked more than once. */
    expect(out).toMatchObject({
      state: 'not-rotated',
      why: expect.stringMatching(/Open the company with your wallet/u)
    });
    expect(declined.asked.wallet).toBe(1);
    expect(w.filed).toEqual([]);
    const given = deviceOn(w, ADA, { released: null, wallet: ADA });
    expect((await given.rotate()).state).toBe('rotated');
    /* Once for the pay key in force, once for this seat's own copy of the new one. */
    expect(given.asked.wallet).toBe(2);
    /* After the rotation, a tab with no released key and a served copy above epoch 0 opens nothing above epoch 0. */
    const k1 = (await deviceOn(w, BO).key()).key;
    const served = deviceOn(w, BO, { released: null, wallet: null, served: k1 });
    /* RED WHEN: a seat with its own copy in the newest rotation takes the served copy instead of opening its own. */
    await expect(served.key()).rejects.toThrow(CompanyKeyNotOpened);
    expect(served.asked.wallet).toBe(1);
  });

  it('A QUIET READ NEVER ASKS THE WALLET: WITH NO KEY RELEASED IT OPENS WHAT THE SERVED COPY LEADS BACK TO AND NAMES EACH EPOCH NOT OPENED', async () => {
    const w = aWorld([ADA, BO, CY]);
    w.retire(CY);
    expect((await deviceOn(w, ADA).rotate()).state).toBe('rotated');
    const bo = deviceOn(w, BO, { released: null, wallet: BO });
    const quiet = await companyKeyHere(bo.doors, { unreleased: 'not-opened' });
    /* RED WHEN: a quiet read asks the wallet, which opens a wallet window on a page load. */
    expect(bo.asked.wallet).toBe(0);
    /* RED WHEN: a quiet read refuses whole, or does not say which epoch this seat's copy was not opened at. */
    expect([quiet.epoch, quiet.newest, quiet.key, quiet.keyAt(0), quiet.notOpened]).toEqual([0, 1, KEY0, KEY0, [1]]);
    /* RED WHEN: an epoch a quiet read left unopened is refused with an untyped error, so its caller cannot tell "not opened yet" from any other failure. */
    expect(() => quiet.keyAt(1)).toThrow(CompanyKeyNotOpened);
    /* RED WHEN: the refusal says the wallet gave no key though a quiet read never asked it. */
    expect(() => quiet.keyAt(1)).toThrow(/has not released one on this visit/u);
    /* An epoch this seat never held a copy of keeps its own refusal. */
    expect(() => quiet.keyAt(2)).toThrow(CompanyKeyNotHeld);
    expect(() => quiet.keyAt(2)).not.toThrow(CompanyKeyNotOpened);
    /* RED WHEN: a page that has not opened the newest key may seal under an older one, or is told it holds no copy. */
    expect(quiet.notSealing).toMatch(/newest key is not opened on this page, because your wallet has not released/u);
    expect(() => quiet.sealing()).toThrow(CompanyKeyBeingChanged);
    /* A press on the same device keeps today's behaviour: it asks the wallet once and opens the newest key. */
    const pressed = await bo.key();
    expect([pressed.epoch, pressed.notOpened, bo.asked.wallet]).toEqual([1, [], 1]);
  });

  it('A QUIET READ WITH THE KEY ALREADY RELEASED ON THIS VISIT OPENS EVERY EPOCH, AS A PRESS DOES, WITHOUT ASKING', async () => {
    const w = aWorld([ADA, BO, CY]);
    w.retire(CY);
    expect((await deviceOn(w, ADA).rotate()).state).toBe('rotated');
    const bo = deviceOn(w, BO);
    const quiet = await companyKeyHere(bo.doors, { unreleased: 'not-opened' });
    /* RED WHEN: a key the wallet already released on this visit is not used by a quiet read. */
    expect([quiet.epoch, quiet.notOpened, bo.asked.wallet]).toEqual([1, [], 0]);
    expect(quiet.keyAt(1)).toBe((await bo.key()).keyAt(1));
  });

  it('A QUIET READ HOLDING NO KEY AT ALL, WITH NOTHING RELEASED AND NO SERVED COPY, IS A KEY NOT OPENED YET', async () => {
    const w = aWorld([ADA, BO, CY]);
    w.retire(CY);
    expect((await deviceOn(w, ADA).rotate()).state).toBe('rotated');
    const bo = deviceOn(w, BO, { released: null });
    const doors = {
      ...bo.doors,
      served: async (): Promise<Hex> => {
        throw new Error('the service did not answer');
      }
    };
    /* RED WHEN: the quiet read's only failure is not the typed "not opened yet" the page offers to open with the wallet. */
    await expect(companyKeyHere(doors, { unreleased: 'not-opened' })).rejects.toThrow(CompanyKeyNotOpened);
    expect(bo.asked.wallet).toBe(0);
  });

  it("a rotation waits while the leaving seat's retirement is filed and not anchored", async () => {
    const w = aWorld([ADA, BO, CY]);
    w.anchorsNot();
    w.retire(CY);
    w.anchorsAgain();
    /* RED WHEN: the key is changed before the leaver's retirement is anchored. */
    expect(await deviceOn(w, ADA).rotate()).toMatchObject({
      state: 'waits',
      why: expect.stringMatching(/retirement of the leaving seat is filed and not yet anchored/u)
    });
    expect(w.filed).toEqual([]);
  });

  it('a rotation waits while another change of the key is filed and not anchored', async () => {
    const w = aWorld([ADA, BO, CY, DEE]);
    w.retire(CY);
    w.anchorsNot();
    expect((await deviceOn(w, ADA).rotate()).state).toBe('filed-not-anchored');
    w.anchorsAgain();
    w.retire(DEE);
    w.filed.length = 0;
    /* RED WHEN: a change of the key is filed while an earlier one is not yet anchored. */
    expect(await deviceOn(w, BO).rotate()).toMatchObject({
      state: 'waits',
      why: expect.stringMatching(/change of the company's key is filed and not yet anchored/u)
    });
    expect(w.filed).toEqual([]);
  });

  it("a rotation's bytes the anchor does not hold are not believed, so the service cannot choose epoch 0's key", async () => {
    const w = aWorld([ADA, BO, CY]);
    w.retire(CY);
    await deviceOn(w, ADA).rotate();
    const k1 = (await deviceOn(w, ADA).key()).key;
    const forged = newSymmetricKey();
    /* The service serves the rotation with the key it replaces sealed again as another key, and that key as this seat's copy. */
    const other = (served: DirectoryFiling[]) =>
      served.map((f) =>
        f.change.kind !== 'rotate' ? f : { ...f, change: { ...f.change, previous: sealedPrevious(k1, forged) } }
      );
    /* RED WHEN: a rotation is read from bytes other than those the anchor holds, so epoch 0's key is the service's choice. */
    await expect(deviceOn(w, BO, { filings: other, served: forged }).key()).rejects.toThrow(
      /other bytes for it than the company's records anchor/u
    );
  });

  it('a seat under an approved removal files no rotation, and one that cannot read who is leaving waits', async () => {
    const w = aWorld([ADA, BO, CY]);
    w.retire(CY);
    /* RED WHEN: a seat whose removal is approved changes the key, or is told its removal is only raised. */
    expect(await deviceOn(w, ADA, { leaving: new Set([ADA.signing.publicKey.toLowerCase()]) }).rotate()).toMatchObject({
      state: 'not-this-seat',
      why: expect.stringMatching(/removal of this seat is approved/u)
    });
    /* RED WHEN: who is under an approved removal cannot be read and the key is changed anyway. */
    expect(await deviceOn(w, ADA, { leaving: new Error('the proposals were not read') }).rotate()).toMatchObject({
      state: 'waits',
      why: expect.stringMatching(/the proposals were not read/u)
    });
    expect(w.filed).toEqual([]);
  });

  it('a staying seat whose served copy is not the key a rotation replaced does not believe that rotation, and seals nothing', async () => {
    const w = aWorld([ADA, BO, CY]);
    w.retire(CY);
    await deviceOn(w, ADA).rotate();
    const served = newSymmetricKey();
    const bo = await deviceOn(w, BO, { served }).key();
    /* RED WHEN: the copy the service serves this seat holds a key the rotations do not lead back to, and the keys are believed. */
    expect([bo.epoch, bo.newest, bo.key]).toEqual([0, 1, served]);
    expect(() => bo.keyAt(1)).toThrow(CompanyKeyNotHeld);
    expect(() => bo.sealing()).toThrow(/does not match the key check of the epoch it names/u);
  });

  it('a rotation whose replaced key does not match or does not open, or whose pay key links elsewhere, is not believed, and every key below it still opens', async () => {
    const w = aWorld([ADA, BO, CY, DEE]);
    w.retire(CY);
    await deviceOn(w, ADA).rotate();
    const k1 = await deviceOn(w, ADA).key();
    w.retire(DEE);
    await aRotation(w, BO, { key: newNonceSecret(), previous: newNonceSecret() });
    const ada = await deviceOn(w, ADA).key();
    /* RED WHEN: the key a rotation says it replaced is believed without its epoch's key check, or the keys below are lost. */
    expect([ada.epoch, ada.newest, ada.key, rotated(ada)]).toEqual([1, 2, k1.key, rotated(k1)]);
    expect(() => ada.sealing()).toThrow(/does not match the key check of the epoch it names/u);
    /* The same company where the replaced key is sealed under another key, and where the replaced pay key is linked under one. */
    for (const [o, why] of [
      [{ previousUnder: newNonceSecret() }, /the key it replaces does not open under it/u],
      [{ payKeyUnder: newNonceSecret() }, /the pay key it links to is not the one the key it replaces derives from/u]
    ] as const) {
      const v = aWorld([ADA, BO, CY, DEE]);
      v.retire(CY);
      await deviceOn(v, ADA).rotate();
      const v1 = await deviceOn(v, ADA).key();
      v.retire(DEE);
      await aRotation(v, BO, { key: newNonceSecret(), previous: v1.payKey!, ...o });
      const here = await deviceOn(v, ADA).key();
      /* RED WHEN: a change whose replaced key or pay key does not lead back stops this seat from holding any key, or is believed. */
      expect([here.epoch, here.newest, here.key, rotated(here)]).toEqual([1, 2, v1.key, rotated(v1)]);
      expect(() => here.sealing()).toThrow(why);
    }
  });

  it('a rotation is filed only when this seat opens the pay key in force and its own copy of the new one', async () => {
    const w = aWorld([ADA, BO, CY]);
    w.retire(CY);
    /* RED WHEN: a change is made without the pay key in force, so nothing links the new key back to it. */
    expect(await deviceOn(w, ADA, { released: CY }).rotate()).toMatchObject({
      state: 'not-rotated',
      why: expect.stringMatching(/holds no pay key of the company's key in force/u)
    });
    /* Ada's copy of the new key is sealed of another key, so it opens to that one. */
    const another = newNonceSecret();
    stand.sealed = (seat, key) => (seat === ADA.seat ? another : key);
    try {
      /* RED WHEN: a change of the key is filed whose filer cannot open its own copy of the new key. */
      expect(await deviceOn(w, ADA).rotate()).toMatchObject({
        state: 'not-rotated',
        why: expect.stringMatching(/could not open its own copy/u)
      });
    } finally {
      stand.sealed = null;
    }
    expect(w.filed).toEqual([]);
  });

  it("nothing in the company's key names a committee or a super admin", () => {
    const source = readFileSync(new URL('./company-key-here.ts', import.meta.url), 'utf8');
    /* RED WHEN: finding or changing the company's key reads the account's committee or the super admin role. */
    expect(source.match(/committee|super.?admin/giu) ?? []).toEqual([]);
  });
});

describe("the company's key read from the seat's public key alone", () => {
  it("opens every key the seat's secret would, so a read of a vault needs no secret", async () => {
    const w = aWorld([ADA, BO, CY]);
    w.retire(CY);
    expect((await deviceOn(w, BO).rotate()).state).toBe('rotated');
    const withSecret = await deviceOn(w, ADA).key();
    const { doors } = deviceOn(w, ADA);
    const reading = { ...doors, material: { signingPublicKey: ADA.signing.publicKey } };
    const read = await companyKeyHere(reading);
    /* RED WHEN: this seat's own copies are found only by its signing secret, so a read must hold the secret to open the company's keys. */
    expect([read.epoch, read.newest, read.key, read.keyAt(0)]).toEqual([
      withSecret.epoch,
      withSecret.newest,
      withSecret.key,
      withSecret.keyAt(0)
    ]);
  });
});

describe('a seat whose copy of the newest key does not open', () => {
  /** Ada, Bo and Cy; Cy leaves; Bo's device changes the key with Ada's copy of the new key sealed of another key. */
  const aBadCopyForAda = async (w: World) => {
    const another = newNonceSecret();
    const held = new Set((await deviceOn(w, BO).key()).payKeys.values());
    stand.sealed = (seat, key) => (seat === ADA.seat && !held.has(key as Hex) ? another : key);
    try {
      expect(await deviceOn(w, BO).rotate()).toMatchObject({ state: 'rotated' });
    } finally {
      stand.sealed = null;
    }
  };

  it('still holds every older key, opens nothing new, and seals nothing', async () => {
    const w = aWorld([ADA, BO, CY]);
    w.retire(CY);
    await aBadCopyForAda(w);
    const bo = await deviceOn(w, BO).key();
    /* RED WHEN: the seat holding the new key believes a change whose copy for another seat is not that key sealed to it. */
    expect(bo.epoch).toBe(0);
    expect(bo.notSealing).toMatch(/is not that key sealed to that seat/u);
    const ada = await deviceOn(w, ADA).key();
    /* RED WHEN: a seat whose copy of the newest key does not open holds no key at all, so it opens nothing sealed before. */
    expect([ada.epoch, ada.newest, ada.keyAt(0), rotated(ada)]).toEqual([0, 1, KEY0, []]);
    expect(() => ada.keyAt(1)).toThrow(CompanyKeyNotHeld);
    /* RED WHEN: a seat that does not hold the newest key may seal under an older one, which the leaver holds. */
    expect(() => ada.sealing()).toThrow(CompanyKeyBeingChanged);
    expect(ada.notSealing).toMatch(/copy of the company's newest key does not open/u);
    /* RED WHEN: the refusal does not say what puts it right: the signer who made the change removed, then a new change. */
    expect(ada.notSealing).toMatch(/once the signer who made that change is removed from the company/u);
    expect(await deviceOn(w, ADA).rotate()).toMatchObject({ state: 'not-needed' });
  });

  it('is repaired by no seat, as a change no device believes; one whose copy opens repairs a newest change it believes', async () => {
    const w = aWorld([ADA, BO, CY]);
    w.retire(CY);
    await aBadCopyForAda(w);
    const repair = (p: Person) => rotateTheCompanyKeyHere(deviceOn(w, p).doors, { repair: true });
    /* RED WHEN: a seat files a repair from a change whose copies it has not checked are each that key sealed to its seat. */
    for (const p of [ADA, BO])
      expect(await repair(p)).toMatchObject({
        state: 'not-rotated',
        why: expect.stringMatching(/holds no copy of the company's newest key/u)
      });
    const v = aWorld([ADA, BO, CY]);
    v.retire(CY);
    expect(await deviceOn(v, BO).rotate()).toMatchObject({ state: 'rotated', epoch: 1 });
    /* RED WHEN: a seat holding the newest key cannot repair it when asked. */
    expect(await rotateTheCompanyKeyHere(deviceOn(v, BO).doors, { repair: true })).toMatchObject({
      state: 'rotated',
      epoch: 2
    });
    const made = newestRotation(v);
    /* A repair is a new key for every staying seat, made from the newest one. */
    expect([made.repairs, made.wraps.map((x) => x.seat).sort()]).toEqual([1, [ADA.seat, BO.seat].sort()]);
    const ada = await deviceOn(v, ADA).key();
    expect([ada.epoch, ada.notSealing]).toEqual([2, null]);
    /* RED WHEN: a repair is filed with nothing asked and nothing owed. */
    expect(await deviceOn(v, BO).rotate()).toMatchObject({ state: 'not-needed' });
  });

  it("a repair asked for while a removal's change of the key is owed files nothing, and the owed change is made first", async () => {
    const w = aWorld([ADA, BO, CY]);
    w.retire(CY);
    const before = w.filings.length;
    /* RED WHEN: a repair asked for files the change a removal owes under the words of a repair. */
    expect(await rotateTheCompanyKeyHere(deviceOn(w, BO).doors, { repair: true })).toMatchObject({
      state: 'waits',
      why: expect.stringMatching(/next action of a signer who stays makes it at its start/u)
    });
    expect(w.filings).toHaveLength(before);
    /* The owed change itself is made by the ordinary change. */
    expect(await deviceOn(w, BO).rotate()).toMatchObject({ state: 'rotated', epoch: 1 });
    expect(newestRotation(w).repairs).toBeUndefined();
  });

  it('a change of the key this device does not believe is refused without promising a change no device makes', async () => {
    const w = aWorld([ADA, BO, CY]);
    w.retire(CY);
    const said = [new CompanyKeyNotBelieved(1, 'the key it replaces does not open under it').message];
    /* RED WHEN: a refusal tells the reader a signer changes or files the key again, which no device does. */
    for (const text of said) expect(text).not.toMatch(/files? the change again|changes the key again/u);
    expect(said[0]).toMatch(/Reload the page/u);
  });

  it('is put right once the signer who made the change is removed: a staying seat changes the key from the newest key it holds', async () => {
    const w = aWorld([ADA, BO, CY, DEE]);
    w.retire(CY);
    await aBadCopyForAda(w);
    const k1 = await deviceOn(w, DEE).key();
    /* RED WHEN: a seat whose own copy opens believes the change though another seat's copy in it is not the seal. */
    expect([k1.epoch, k1.newest]).toEqual([0, 1]);
    /* Bo is retired; the chain still holds his seat. */
    w.retire(BO, false);
    /* RED WHEN: the key is changed past Bo's change while the account still holds Bo. */
    expect(await deviceOn(w, ADA).rotate()).toMatchObject({
      state: 'not-rotated',
      why: expect.stringMatching(/not removed from the company yet/u)
    });
    expect(w.filed).toEqual(['rotate 6']);
    /* The super admins take Bo's seat off the chain. */
    w.chain.delete(BO.seat);
    /* RED WHEN: a seat whose copy of the newest key did not open cannot change the key once its filer is removed. */
    expect(await deviceOn(w, ADA).rotate()).toMatchObject({ state: 'rotated', epoch: 2 });
    expect(newestRotation(w)).toMatchObject({ epoch: 2, replaces: 0 });
    /* RED WHEN: a retired seat gets a copy of the new key. */
    expect(
      newestRotation(w)
        .wraps.map((x) => x.seat)
        .sort()
    ).toEqual([ADA.seat, DEE.seat].sort());
    const ada = await deviceOn(w, ADA).key();
    const dee = await deviceOn(w, DEE).key();
    /* RED WHEN: a staying seat does not read the new key, or cannot seal under it. */
    expect([ada.epoch, ada.newest, ada.keyAt(0), ada.sealing().epoch]).toEqual([2, 2, KEY0, 2]);
    expect([dee.epoch, dee.key, dee.keyAt(0), dee.sealing().epoch]).toEqual([2, ada.key, KEY0, 2]);
    /* RED WHEN: the answers the new change found waiting are not counted against the inbox of the key it replaced. */
    expect([...ada.answered.keys()]).toEqual([0]);
    /* RED WHEN: the new seed is not held by every seat that stays. */
    expect(rotated(ada).map(([e]) => e)).toEqual([2]);
    expect(rotated(dee).map(([e]) => e)).toEqual([2]);
    expect(rotated(dee).at(-1)).toEqual(rotated(ada).at(-1));
    /* RED WHEN: the keys found before the directory is believed do not follow a change back to the older key it names. */
    const found = await keysInTheFilings(ACC, w.filings, {
      served: async () => {
        throw new Error('not served');
      },
      payKeyOpened: async (copy) => openedBy(ADA, copy)
    });
    expect([found.keyAt(2), found.keyAt(0)]).toEqual([ada.key, KEY0]);
    /* RED WHEN: the removed signer holds the new key. */
    const bo = await deviceOn(w, BO).key();
    expect([bo.epoch, bo.newest]).toEqual([0, 2]);
    expect(() => bo.keyAt(2)).toThrow(CompanyKeyNotHeld);
  });

  it('a change not believed for its pay key link is put right the same way, from the key below it', async () => {
    const w = aWorld([ADA, BO, CY, DEE]);
    w.retire(CY);
    await deviceOn(w, ADA).rotate();
    const k1 = await deviceOn(w, ADA).key();
    w.retire(DEE);
    await aRotation(w, BO, {
      key: newNonceSecret(),
      previous: k1.payKey!,
      payKeyUnder: newNonceSecret()
    });
    w.retire(BO);
    /* RED WHEN: a change no seat believes cannot be passed over once its filer is removed. */
    expect(await deviceOn(w, ADA).rotate()).toMatchObject({ state: 'rotated', epoch: 3 });
    expect(newestRotation(w)).toMatchObject({ epoch: 3, replaces: 1 });
    const ada = await deviceOn(w, ADA).key();
    expect([ada.epoch, ada.newest, ada.keyAt(1), ada.keyAt(0), ada.sealing().epoch]).toEqual([3, 3, k1.key, KEY0, 3]);
    expect(rotated(ada).map(([e]) => e)).toEqual([1, 3]);
  });

  it('a seat that opened the epoch before keeps that key and its seed', async () => {
    const w = aWorld([ADA, BO, CY, DEE]);
    w.retire(CY);
    expect(await deviceOn(w, ADA).rotate()).toMatchObject({ state: 'rotated', epoch: 1 });
    const before = await deviceOn(w, ADA).key();
    w.retire(DEE);
    await aBadCopyForAda(w);
    const ada = await deviceOn(w, ADA).key();
    /* RED WHEN: only the copy in the newest change of the key is tried, so the seat falls back past keys it can open. */
    expect([ada.epoch, ada.newest, ada.key, ada.keyAt(0), rotated(ada)]).toEqual([
      1,
      2,
      before.key,
      KEY0,
      rotated(before)
    ]);
    expect(rotated(ada).map(([e]) => e)).toEqual([1]);
    expect(() => ada.sealing()).toThrow(CompanyKeyBeingChanged);
  });

  it("a run sealed before the change of the key is still read on that seat's device", async () => {
    const w = aWorld([ADA, BO, CY]);
    w.retire(CY);
    const id = 'run_beforechange';
    const run = signRunFiling(
      ACC,
      {
        id,
        accountId: ACC,
        period: '2026-11',
        status: 'draft',
        keyEpoch: 0,
        payslips: [],
        proposalIds: [],
        sealed: sealRecord('payroll', ACC, { employees: [], totals: {}, proposalIds: {} }, KEY0)
      },
      BO.signing.secret
    );
    await aBadCopyForAda(w);
    const ada = await deviceOn(w, ADA).key();
    const rotatedAt = w.dir.rotations!.at(-1)!.version;
    const here = (): DirectoryHere => {
      const base = w.here();
      return {
        ...base,
        leafOf: () => null,
        retiredOnChain: () => null,
        another: new Set(),
        at: () => null,
        records: {
          ...base.records,
          asked: { records: new Set(), kinds: new Set(['run:run:']) },
          history: new Map([
            [
              recordKeyOf({ store: 'run', kind: 'run', id }),
              [
                {
                  version: 1,
                  digest: runEntry(ACC, run, 1).digest,
                  filedBy: BO.signing.publicKey.toLowerCase(),
                  batch: 1,
                  dirVersion: rotatedAt - 1
                }
              ]
            ]
          ]),
          directory: new Map([...base.records.directory].map(([v, d]) => [v, { ...d, batch: v === rotatedAt ? 2 : 0 }]))
        }
      };
    };
    const records = recordsHereServing({ runs: async () => [run], directory: async () => here() });
    /* RED WHEN: a seat whose copy of the newest key does not open cannot read a run sealed under a key it still holds. */
    expect((await keptRunHere(records, ACC, id, ada)).run.id).toBe(id);
  });
});

aCompanyWhoseSignersChange();

describe("the keys a device can reach from the directory's filings, before any is believed", () => {
  it("reaches every epoch from this seat's own copy, or from a served copy that matches the newest check, and never more", async () => {
    const w = aWorld([ADA, BO, CY]);
    w.retire(CY);
    const [payOne, payTwo] = [newNonceSecret(), newNonceSecret()];
    const [one, two] = [companyKeyOfPayKey(payOne), companyKeyOfPayKey(payTwo)];
    await aRotation(w, BO, { key: payOne, previous: PAY0 });
    w.seat(DEE);
    w.retire(DEE);
    await aRotation(w, BO, { key: payTwo, previous: payOne });
    const reach = async (served: Hex, released: Person | null) => {
      const found = await keysInTheFilings(ACC, w.filings, {
        served: async () => served,
        payKeyOpened: async (copy) => (released === null ? null : openedBy(released, copy))
      });
      return [0, 1, 2].flatMap((e) => {
        try {
          return [found.keyAt(e)];
        } catch {
          return [];
        }
      });
    };
    /* RED WHEN: a seat's own copy in the newest change is not opened, or the keys it replaced are not walked back to epoch 0. */
    expect(await reach(KEY0, ADA)).toEqual([KEY0, one, two]);
    /* RED WHEN: a seat seated after the change, served the newest key, does not reach the older ones through it. */
    expect(await reach(two, null)).toEqual([KEY0, one, two]);
    /* RED WHEN: a key is reached without the wallet's key or a served copy that matches a change's check. */
    expect(await reach(KEY0, null)).toEqual([KEY0]);
    /* RED WHEN: a copy wrapped to a retired seat opens for it. */
    expect(await reach(KEY0, CY)).toEqual([KEY0]);
  });

  it("takes no key from a copy that does not open to its change's key check", async () => {
    const w = aWorld([ADA, BO, CY]);
    w.retire(CY);
    const foreign = newNonceSecret();
    const payKey = newNonceSecret();
    await aRotation(w, BO, { key: payKey, previous: PAY0 });
    /* RED WHEN: a key is taken from this seat's copy without checking it against the change's key check. */
    const found = await keysInTheFilings(ACC, w.filings, {
      served: async () => KEY0,
      payKeyOpened: async (copy) => (openedBy(ADA, copy) === payKey ? foreign : null)
    });
    expect([found.epoch, found.keyAt(0)]).toEqual([0, KEY0]);
    /* RED WHEN: a key that failed its check is handed out, or its absence is refused as anything but a key not held. */
    expect(() => found.keyAt(1)).toThrow(CompanyKeyNotHeld);
    /* RED WHEN: keys found before the directory is believed seal a record. */
    expect(() => found.sealing()).toThrow(CompanyKeyBeingChanged);
  });
});

describe("one removal on two staying seats' devices ends with the company's key changed", () => {
  it("Bo's device carries Cy's removal and changes the key; Ada reads epoch 1 with its seed and epoch 0, and Cy holds nothing new", async () => {
    const remove = { viewingKey: KEY, leaf: CY_SEAT.seat, name: 'cy' };
    expect(await removeSignerOnDevice(deviceOf(ADA_SEAT, { changesTheKey: true }), remove)).toMatchObject({
      state: 'waiting-for-approvals'
    });
    events.length = 0;
    const carried = await removeSignerOnDevice(deviceOf(BO_SEAT, { changesTheKey: true }), remove);
    /* RED WHEN: the staying device that carries a removal does not change the key once the chain takes the leaf off. */
    expect(carried).toMatchObject({ state: 'done', rotation: { state: 'rotated', epoch: 1 } });
    expect(seatsOnTheChain()).toEqual([ADA_SEAT.seat, BO_SEAT.seat]);
    const filing = (await directoryFilingsNow()).at(-1)!;
    /* RED WHEN: the retirement or the change of the key is filed before the leaf is off the chain, or either is not anchored. */
    expect(events.slice(-5)).toEqual([
      `chain removeSignerAndSetThreshold removing ${CY_SEAT.seat}`,
      `directory ${filing.version - 1} retire`,
      'anchored',
      `directory ${filing.version} rotate`,
      'anchored'
    ]);
    /* RED WHEN: a retired seat gets a copy of the new key. */
    expect(
      rotationIn(filing)
        .wraps.map((x) => x.seat)
        .sort()
    ).toEqual([ADA_SEAT.seat, BO_SEAT.seat].sort());
    const read = (s: typeof ADA_SEAT) =>
      companyKeyHere({
        ...companyKeyDoorsOf(s),
        accountId: CO,
        material: { signingSecret: s.signingSecret },
        records: deviceOf(s).records!
      });
    const ada = await read(ADA_SEAT);
    /* RED WHEN: the staying seat does not read epoch 1, its seed, or epoch 0's key through it. */
    expect([ada.epoch, ada.newest, ada.keyAt(0), rotated(ada).map(([e]) => e)]).toEqual([1, 1, KEY, [1]]);
    expect(ada.sealing().epoch).toBe(1);
    const cy = await read(CY_SEAT);
    /* RED WHEN: the leaver gets a key above the epoch they held. */
    expect(cy.epoch).toBe(0);
    expect(() => cy.keyAt(1)).toThrow(CompanyKeyNotHeld);
    const versions = (await directoryFilingsNow()).length;
    const again = await removeSignerOnDevice(deviceOf(CY_SEAT, { changesTheKey: true }), remove);
    /* RED WHEN: the leaver's device changes the key once its removal is done. */
    expect(again).toMatchObject({ state: 'done', rotation: { state: 'not-this-seat' } });
    expect((await directoryFilingsNow()).length).toBe(versions);
  }, 170_000);
});

describe("the company's key is changed for every seat that stays, after the waits every change after a removal shares", () => {
  it('changes the key for a staying seat whose own wallet has not attested its records key yet, so sealing resumes on every device', async () => {
    for (const [what, unattested] of [
      ['one seat unattested', [DEE]],
      ['the roster unread, so no seat attested', [ADA, BO, DEE]]
    ] as const) {
      const w = aWorld([ADA, BO, CY, DEE]);
      w.retire(CY);
      for (const p of unattested) w.unattested.add(p.seat);
      /* A seat attests its records key only by an offer and a fold, which both seal, and sealing is paused until the key changes. */
      await expect((async () => (await deviceOn(w, DEE).key()).sealing())(), what).rejects.toThrow(
        CompanyKeyBeingChanged
      );
      /* RED WHEN: the change waits for an attestation that can only be filed by sealing, so every device's sealing stays paused for good. */
      expect(await deviceOn(w, ADA).rotate(CY), what).toMatchObject({ state: 'rotated', epoch: 1 });
      /* RED WHEN: a seat that stays is left out of the new key's copies because its attestation is not filed yet. */
      expect(
        newestRotation(w).wraps.map((x) => x.seat),
        what
      ).toEqual([ADA.seat, BO.seat, DEE.seat]);
      const ada = await deviceOn(w, ADA).key();
      const dee = await deviceOn(w, DEE).key();
      /* RED WHEN: sealing is still paused after the change on the device that made it, or on the unattested seat's own device, so its offer can never be filed. */
      expect(ada.sealing().epoch, what).toBe(1);
      expect(dee.sealing(), what).toEqual(ada.sealing());
    }
  });

  it("the shared waits: not from the leaver's own wallet, the role check the caller passes, and what is owed once nothing waits", async () => {
    const w = aWorld([ADA, BO, CY]);
    w.retire(CY);
    const here = w.here();
    const seatOf_ = (p: Person) => here.dir.seats.find((x) => x.seat === p.seat);
    const doors = { leaving: async () => new Set<string>() };
    /* RED WHEN: the leaving seat's own wallet makes a new key or a new secret for the seats that stay. */
    expect(await removalWaitsHere(here, seatOf_(ADA), { leaf: ADA.seat }, () => null, doors)).toEqual({
      state: 'not-this-seat',
      why: 'this seat is the one leaving'
    });
    /* RED WHEN: the role check is not the caller's, so a vault's change asks the company key's role. */
    expect(
      await removalWaitsHere(here, seatOf_(BO), {}, () => "this seat may not file the vault's secret", doors)
    ).toEqual({ state: 'not-this-seat', why: "this seat may not file the vault's secret" });
    expect(await removalWaitsHere(here, undefined, {}, () => null, doors)).toMatchObject({ state: 'not-this-seat' });
    /* RED WHEN: a removal carried out and anchored is not reported owed after the newest change of the key, with the seat that acts. */
    expect(await removalWaitsHere(here, seatOf_(BO), {}, () => null, doors)).toEqual({
      state: 'ready',
      seat: seatOf_(BO),
      owed: { after: 4, since: 0 }
    });
    w.chain.add(DEE.seat);
    /* RED WHEN: a seat the chain holds and the directory has no entry for does not make the change wait. */
    expect(await removalWaitsHere(w.here(), seatOf_(BO), {}, () => null, doors)).toMatchObject({ state: 'waits' });
  });

  it("a vault's change waits for a seat admitted after the company's key changed to file its entry; the key, owed nothing, does not", async () => {
    const w = aWorld([ADA, BO]);
    w.chain.add(DEE.seat);
    const here = w.here();
    const bo = here.dir.seats.find((x) => x.seat === BO.seat);
    const asked = { admitted: 0 };
    const doors = {
      leaving: async () => new Set<string>(),
      admitted: async () => {
        asked.admitted += 1;
        return new Set([DEE.seat.toLowerCase()]);
      }
    };
    /* RED WHEN: a vault's change made while no key change is owed leaves out a seat the roster admitted that has filed no entry yet. */
    expect(await removalWaitsHere(here, bo, { admittedFirst: true }, () => null, doors)).toEqual({
      state: 'waits',
      why: "the chain holds a seat the company's directory has no entry for yet; that seat files its entry first"
    });
    /* RED WHEN: a company key owed no change reports a wait for every seat being admitted. */
    expect(await removalWaitsHere(here, bo, {}, () => null, doors)).toEqual({ state: 'not-needed' });
    expect(asked.admitted).toBe(1);
    /* Once that seat's entry is not one the roster admitted, nothing waits. */
    expect(
      await removalWaitsHere(here, bo, { admittedFirst: true }, () => null, {
        ...doors,
        admitted: async () => new Set<string>()
      })
    ).toEqual({ state: 'not-needed' });
  });
});
