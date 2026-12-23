import { keyCheckOf, sealedPrevious } from 'vaults-core/core/company-key.js';
import { type Hex, newSymmetricKey, sign } from 'vaults-core/core/crypto.js';
import { seatInvitationMessage, type SeatInvitationTerms } from 'vaults-core/core/invitation.js';
import type { SeatOpening } from 'vaults-core/core/seat-opening.js';
import { ALL_VAULTS, rightsOfRole, rightsScopeOf, scopeOfRole } from 'vaults-core/core/seat-rights.js';
import { EVERY_RIGHT } from 'vaults-core/core/vault-approvers.js';
import {
  believedDirectory as believedWith,
  directoryReplayed as replayedWith
} from 'vaults-core/midnight/directory-replayed.js';
import { directoryEntry, recordKeyOf } from 'vaults-core/midnight/record-manifest.js';
import { GENESIS } from 'vaults-core/midnight/record-tree.js';
import { DIRECTORY } from 'vaults-core/midnight/records-held.js';
import {
  type AccountHeld,
  asAMember,
  type ChainHolders,
  type Directory,
  type DirectoryEntry,
  type DirectoryFiling,
  emptyDirectory,
  proofsOpenedWith,
  type RetiredOnChain
} from 'vaults-core/midnight/seat-directory.js';
import { directoryReplaysInMemory, type DirectoryReplaysKept } from 'vaults-web-shared/directory-replays-kept.js';
import { leafOfTheContract, leavesOfTheContract } from 'vaults-web-shared/testing/directory-seats.js';
import {
  invitedLeafOfTheTestChain,
  invitedSeatsOfTheTestChain,
  proposalIdentityOfTheContract,
  proposalMadeByHere
} from 'vaults-web-shared/testing/invitation-approved.js';
import {
  type DirectoryBelieved,
  directoryWithItsRecordsHere,
  passedOverSaid,
  type RecordsHeldHere
} from 'vaults-web-shared/vault-page-doors.js';
import { describe, expect, it } from 'vitest';

import {
  ACCOUNT,
  ADA,
  applyFiling,
  asMember,
  atTheServer,
  believedDirectory,
  BO,
  carriedIn,
  chainOf,
  claim,
  claimOf,
  CO,
  copiesOf,
  CY,
  directoryReplayed,
  entryFor,
  FOUNDER,
  FOUNDING,
  holdersRead,
  invitationFor,
  LABEL,
  onTheChain,
  refusal,
  retireFiling,
  type Retirement,
  rotationOf,
  type Seat,
  seatOf,
  sha,
  signedAsIs,
  VIEWING,
  withAll
} from './seat-directory.test-support.js';

describe('WHAT A DEVICE BELIEVES OF A DIRECTORY ITS RECORDS PASSED VERSIONS OF', () => {
  /** A retirement filed as `version`, its removal carried on the chain. */
  const retiredAt = (version: number, change: Retirement): DirectoryFiling =>
    retireFiling({ ...emptyDirectory(CO), version: version - 1 }, change, version);

  describe('ON A DEVICE', () => {
    /** A device's read of `filings`, the company's records having anchored versions 1 and `last` and passed over those between. */
    const readOf = (
      filings: readonly DirectoryFiling[],
      last: number,
      leaves = leavesOfTheContract,
      founding: string | null = FOUNDING
    ) => {
      const atAnchor = { approvals: 1, seatBar: 1, seats: [ADA.seat, CY.seat] };
      const leaf = (v: number) => ({
        version: v,
        digest: directoryEntry(filings[v - 1]!).digest,
        filedBy: ADA.signing.publicKey,
        batch: v === 1 ? 0 : 1,
        dirVersion: v
      });
      const holders = {
        seats: [ADA.seat, CY.seat],
        approvals: 1,
        signerRoot: '00'.repeat(32) as Hex,
        signers: [ADA.seat as Hex, CY.seat as Hex]
      };
      const records: RecordsHeldHere = {
        head: '11'.repeat(32),
        reached: GENESIS,
        stopped: null,
        asked: { records: new Set<string>(), kinds: new Set<string>() },
        history: new Map([[recordKeyOf(DIRECTORY), [leaf(1), leaf(last)]]]),
        notYetAnchored: [],
        directory: new Map([1, last].map((v) => [v, { digest: leaf(v).digest, batch: leaf(v).batch, held: holders }])),
        held: (v: number) => (v === 1 || v === last ? atAnchor : v < last ? null : undefined)
      };
      return directoryWithItsRecordsHere({
        accountId: CO,
        label: LABEL,
        viewingKey: VIEWING,
        filings: async () => filings,
        attested: async () => [],
        anchored: async () => records,
        leaves,
        retiredOnChain: async (seats: readonly string[]) =>
          new Map(seats.map((s) => [s, carriedIn(filings)(s)] as const)),
        proposalIdentity: proposalIdentityOfTheContract,
        invitedSeats: invitedSeatsOfTheTestChain,
        holders: async () => holdersRead(founding)
      });
    };
    it("AN ENTRY IS BELIEVED ONLY AS THIS DEVICE'S VAULT WORKER WORKED OUT ITS OPENING'S LEAF", async () => {
      const filings = [claim(ADA, 1), claim(BO, 2)];
      expect((await readOf(filings, 2)).dir.seats.map((x) => x.seat)).toEqual([ADA.seat, BO.seat]);
      /* The worker says Bo's opening makes Ada's leaf. RED WHEN: the replay believes an entry the worker's leaf does not match. */
      const crossed = async (os: readonly SeatOpening[]) =>
        os.map((o) => (o.publicKey === BO.opening.publicKey ? ADA.seat : leafOfTheContract(o)));
      expect((await readOf(filings, 2, crossed)).dir.seats.map((x) => x.seat)).toEqual([ADA.seat]);
      /* RED WHEN: a worker answer that leaves an opening out is read as if it had answered for each. */
      await expect(readOf(filings, 2, async (os) => os.slice(1).map(leafOfTheContract))).rejects.toThrow(
        /could not work out the leaves/u
      );
    });

    it('A DEVICE WHOSE WALLET NAMES NO FOUNDING SEAT BELIEVES NO ENTRY AT ALL', async () => {
      /* RED WHEN: with no founding seat read off the account, the first seat or the first entry is taken for it, so an uninvited entry is believed. */
      expect((await readOf([claim(ADA, 1), claim(BO, 2)], 2, leavesOfTheContract, null)).dir.seats).toEqual([]);
    });

    it("A CHANGE OF THE COMPANY'S KEY PASSED OVER IS NOT SAID TO BE FILED AGAIN, WHILE THE RETIREMENT PASSED OVER WITH IT IS SAID FILED AGAIN WITH ITS REMOVAL", async () => {
      const retireBo = { kind: 'retire', seat: BO.seat, threshold: 1 } as const;
      const key = newSymmetricKey();
      const rotate = signedAsIs(
        { ...emptyDirectory(CO), version: 3 },
        {
          kind: 'rotate',
          epoch: 1,
          keyCheck: keyCheckOf(CO, 1, key),
          after: 3,
          wraps: copiesOf(key, [ADA]),
          previous: sealedPrevious(key, VIEWING),
          previousPayKey: VIEWING,
          waiting: []
        },
        [ADA],
        4
      );
      /* Versions 2 to 4 - Bo's entry, his retirement and the change of key after it - are passed over by the records. */
      const filings = [claim(ADA, 1), claim(BO, 2), retiredAt(3, retireBo), rotate, claim(CY, 5)];
      const here = await readOf(filings, 5);
      /* RED WHEN: a change of key passed over is said to be filed again. */
      const said = passedOverSaid(here)!;
      expect(said).toMatch(/versions 2, 3, 4 of its directory/u);
      expect(said).toMatch(
        /the retirement version 3 holds is filed again when a signer who stays finishes that removal again/u
      );
      expect(said).not.toMatch(/version 3, 4 holds/u);
    });
  });
});

describe("A CHANGE OF THE COMPANY'S KEY: FILED BY ONE SEAT AFTER A RETIREMENT, AND BELIEVED ONLY AS THE DIRECTORY SHOWS IT WHOLE", () => {
  const three = withAll([ADA, BO, CY]);
  const everyone = chainOf([ADA, BO, CY]);
  const stayed = chainOf([ADA, BO]);
  /* Cy retired at version 4 by Ada at the bar of one, once the chain had taken him off. */
  const retired = applyFiling(three, retireFiling(three, { kind: 'retire', seat: CY.seat, threshold: 1 }), {
    label: LABEL,
    account: ACCOUNT,
    chain: stayed
  });
  const onDevice = (chain: ChainHolders | null = stayed) => ({ label: LABEL, account: ACCOUNT, chain });
  /** A change of key as a staying seat's device makes it: a new pay key sealed to `seats`, after `after`. */
  const rotation = (
    dir: Directory,
    o: {
      epoch?: number;
      after?: number;
      seats?: readonly Seat[];
      by?: Seat;
      key?: Hex;
      previous?: Hex;
      repairs?: number;
      replaces?: number | string;
      waiting?: readonly Hex[];
    } = {},
    version = dir.version + 1
  ): DirectoryFiling => {
    const epoch = o.epoch ?? ((dir.rotations ?? []).slice(-1)[0]?.epoch ?? 0) + 1;
    const key = o.key ?? newSymmetricKey();
    const seats = o.seats ?? [ADA, BO];
    return signedAsIs(
      dir,
      {
        kind: 'rotate',
        epoch,
        keyCheck: keyCheckOf(CO, epoch, key),
        after: o.after ?? 4,
        wraps: copiesOf(key, seats),
        previous: sealedPrevious(key, o.previous ?? VIEWING),
        previousPayKey: VIEWING,
        waiting: o.waiting ?? [],
        ...(o.repairs === undefined ? {} : { repairs: o.repairs }),
        ...(o.replaces === undefined ? {} : { replaces: o.replaces })
      },
      [o.by ?? ADA],
      version
    );
  };

  it('a change of key after a retirement is believed, at the next epoch, recording the retirement it follows', () => {
    expect(retired.seats.find((x) => x.seat === CY.seat)!.retiredAt).toBe(4);
    const r = rotation(retired);
    const after = applyFiling(retired, r, onDevice());
    expect(after.version).toBe(5);
    expect(after.rotations?.map((x) => [x.version, x.epoch, x.after, x.keyCheck])).toEqual([
      [5, 1, 4, rotationOf(r).keyCheck]
    ]);
    /* Replayed from every filing against the account now, the same change of key is believed. */
    const filings = [
      claim(ADA, 1),
      claim(BO, 2),
      claim(CY, 3),
      retireFiling(three, { kind: 'retire', seat: CY.seat, threshold: 1 }),
      r
    ];
    const replayed = directoryReplayed(CO, filings, LABEL, ACCOUNT, {
      approvals: 1,
      seatBar: 1,
      seats: [ADA.seat, BO.seat]
    });
    expect(replayed.refused.size).toBe(0);
    expect(replayed.dir.rotations?.map((x) => x.epoch)).toEqual([1]);
    /* RED WHEN: the epoch step is unchecked, so a change of key can skip an epoch or name one already used. */
    expect(refusal(() => applyFiling(retired, rotation(retired, { epoch: 2 }), onDevice()))).toBe('not-the-next-epoch');
    expect(refusal(() => applyFiling(after, rotation(after, { epoch: 1, after: 4 }), onDevice()))).toBe(
      'not-the-next-epoch'
    );
    /* RED WHEN: `after` is unchecked, so a change of key names a retirement other than the newest. */
    expect(refusal(() => applyFiling(retired, rotation(retired, { after: 3 }), onDevice()))).toBe(
      'no-retirement-since'
    );
    /* RED WHEN: the wrap set is unchecked: a change of key leaving out a staying seat, wrapping the retired one, or one seat twice. */
    expect(refusal(() => applyFiling(retired, rotation(retired, { seats: [ADA] }), onDevice()))).toBe(
      'wraps-not-the-seats'
    );
    expect(refusal(() => applyFiling(retired, rotation(retired, { seats: [ADA, BO, CY] }), onDevice()))).toBe(
      'wraps-not-the-seats'
    );
    expect(refusal(() => applyFiling(retired, rotation(retired, { seats: [ADA, ADA] }), onDevice()))).toBe(
      'wraps-not-the-seats'
    );
  });

  it('A SEAT THE ACCOUNT STOPPED HOLDING THAT THE DIRECTORY NEVER RETIRED GETS NO COPY OF A KEY CHANGED AFTER IT LEFT; A KEY CHANGED WHILE IT WAS HELD STILL WRAPS IT', () => {
    const boGone = chainOf([ADA]);
    /* RED WHEN: a change of key must wrap a seat the account no longer holds, so a person removed with no retirement reads every later key. */
    expect(applyFiling(retired, rotation(retired, { seats: [ADA] }), onDevice(boGone)).rotations).toHaveLength(1);
    expect(refusal(() => applyFiling(retired, rotation(retired, { seats: [ADA, BO] }), onDevice(boGone)))).toBe(
      'wraps-not-the-seats'
    );
    const filings = (seats: readonly Seat[]) => [
      claim(ADA, 1),
      claim(BO, 2),
      claim(CY, 3),
      retireFiling(three, { kind: 'retire', seat: CY.seat, threshold: 1 }),
      rotation(retired, { seats })
    ];
    const heldThen = (late: readonly Seat[]) => (v: number) => ({
      approvals: 1,
      seatBar: 1,
      seats: (v <= 4 ? [ADA, BO] : late).map((x) => x.seat)
    });
    /* RED WHEN: the replay holds a change of key to the seats the directory holds rather than those the account held as it was anchored. */
    expect(directoryReplayed(CO, filings([ADA]), LABEL, ACCOUNT, undefined, heldThen([ADA])).refused.size).toBe(0);
    expect(directoryReplayed(CO, filings([ADA, BO]), LABEL, ACCOUNT, undefined, heldThen([ADA])).refused.get(5)).toBe(
      'wraps-not-the-seats'
    );
    /* The control: anchored while the account still held Bo, the same history replays as it always did. */
    expect(directoryReplayed(CO, filings([ADA, BO]), LABEL, ACCOUNT, undefined, heldThen([ADA, BO])).refused.size).toBe(
      0
    );
  });

  it('a change of key filed by a retired seat, a limited seat, a seat off the chain, a stranger, or with no retirement since the key last changed, is not believed', () => {
    /* RED WHEN: a retired seat may change the key it was removed from. */
    expect(refusal(() => applyFiling(retired, rotation(retired, { by: CY }), onDevice(everyone)))).toBe('seat-retired');
    /* RED WHEN: a seat the account no longer holds changes the key. */
    expect(refusal(() => applyFiling(retired, rotation(retired, { by: BO }), onDevice(chainOf([ADA]))))).toBe(
      'filer-not-seated'
    );
    expect(
      refusal(() =>
        applyFiling(retired, rotation(retired, { by: BO }), {
          label: LABEL,
          account: ACCOUNT,
          chain: null,
          now: { approvals: 1, seatBar: 1, seats: [ADA.seat] }
        })
      )
    ).toBe('filer-not-seated');
    /* RED WHEN: a key the directory holds no seat for changes the key. */
    expect(refusal(() => applyFiling(retired, rotation(retired, { by: seatOf('mal', 7) }), onDevice()))).toBe(
      'filer-not-seated'
    );
    /* Bo a limited seat at version 4, as the judge would read a directory holding one, then Cy retired at version 5. */
    const boLater = {
      ...three,
      version: 4,
      seats: three.seats.map((x) => (x.seat === BO.seat ? { ...x, role: 'limited' as const } : x))
    };
    const cyOut = applyFiling(
      boLater,
      retireFiling(boLater, { kind: 'retire', seat: CY.seat, threshold: 1 }),
      onDevice(stayed)
    );
    /* RED WHEN: a seat whose role may not file a proposal changes the key. */
    expect(refusal(() => applyFiling(cyOut, rotation(cyOut, { by: BO, after: 5 }), onDevice()))).toBe(
      'filer-may-not-rotate'
    );
    expect(applyFiling(cyOut, rotation(cyOut, { by: ADA, after: 5 }), onDevice()).rotations).toHaveLength(1);
    /* RED WHEN: the key changes with no retirement filed since it last changed, or with none at all. */
    const once = applyFiling(retired, rotation(retired), onDevice());
    expect(refusal(() => applyFiling(once, rotation(once, { after: 4 }), onDevice()))).toBe('no-retirement-since');
    expect(
      refusal(() => applyFiling(three, rotation(three, { seats: [ADA, BO, CY], after: 3 }), onDevice(everyone)))
    ).toBe('no-retirement-since');
  });

  it("a change of key seals each seat's copy as one sealed key, links to the key it replaces, and names each waiting answer once", () => {
    const r = rotationOf(rotation(retired));
    const own = r.wraps[0]!;
    const refusedWith = (change: object) =>
      refusal(() => applyFiling(retired, signedAsIs(retired, { ...r, ...change }, [ADA]), onDevice()));
    /* RED WHEN: a copy is taken without its length or format tag checked, before anyone opens it. */
    expect(refusedWith({ wraps: [{ ...own, sealed: `02${own.sealed.slice(2)}` }, r.wraps[1]] })).toBe('not-a-change');
    expect(refusedWith({ wraps: [{ ...own, sealed: own.sealed.slice(2) }, r.wraps[1]] })).toBe('not-a-change');
    /* RED WHEN: a change carries no 32-byte link to the pay key it replaces. */
    expect(refusedWith({ previousPayKey: 'ab'.repeat(31) })).toBe('not-a-change');
    /* RED WHEN: a link that is not a field element passes, which every seat's device would throw on opening. */
    expect(refusedWith({ previousPayKey: 'ff'.repeat(32) })).toBe('not-a-change');
    expect(refusedWith({ seed: { epoch: 1, sealed: {} } })).toBe('not-a-change');
    /* Bo retired too, at version 6; the key changes a second time, for Ada alone. */
    const r1 = rotation(retired);
    const once = applyFiling(retired, r1, onDevice());
    const boOut = applyFiling(
      once,
      retireFiling(once, { kind: 'retire', seat: BO.seat, threshold: 1 }),
      onDevice(chainOf([ADA]))
    );
    expect(
      applyFiling(boOut, rotation(boOut, { seats: [ADA], after: 6 }), onDevice(chainOf([ADA]))).rotations?.map(
        (x) => x.epoch
      )
    ).toEqual([1, 2]);
    /* RED WHEN: the waiting answers are unchecked: one named twice, or one that is no digest. */
    const d = 'd1'.repeat(32) as Hex;
    expect(refusal(() => applyFiling(retired, rotation(retired, { waiting: [d, d] }), onDevice()))).toBe(
      'not-a-change'
    );
    expect(refusal(() => applyFiling(retired, rotation(retired, { waiting: ['zz' as Hex] }), onDevice()))).toBe(
      'not-a-change'
    );
    expect(
      applyFiling(retired, rotation(retired, { waiting: [d, 'd2'.repeat(32) as Hex] }), onDevice()).rotations
    ).toHaveLength(1);
  });

  it('a repair of the newest key is believed with no new retirement, and a repair of any other is not', () => {
    const k1 = newSymmetricKey();
    const once = applyFiling(retired, rotation(retired, { key: k1 }), onDevice());
    /* RED WHEN: a repair is held to the retirement rule, so a key whose copies did not open can never be replaced. */
    const repaired = applyFiling(once, rotation(once, { repairs: 1, previous: k1 }), onDevice());
    expect(repaired.rotations?.map((x) => [x.epoch, x.repairs ?? null, x.after])).toEqual([
      [1, null, 4],
      [2, 1, 4]
    ]);
    /* RED WHEN: a repair may name a key other than the newest. */
    expect(refusal(() => applyFiling(repaired, rotation(repaired, { repairs: 1 }), onDevice()))).toBe('not-a-repair');
    expect(refusal(() => applyFiling(retired, rotation(retired, { repairs: 1 }), onDevice()))).toBe('not-a-repair');
    /* RED WHEN: a repair may follow another retirement than the key it repairs. */
    expect(refusal(() => applyFiling(once, rotation(once, { repairs: 1, after: 3 }), onDevice()))).toBe(
      'no-retirement-since'
    );
    /* Bo retired at version 6, after the key last changed: his leaving waits for a change of key of its own. */
    const boRetire = retireFiling(once, { kind: 'retire', seat: BO.seat, threshold: 1 });
    const boOut = applyFiling(once, boRetire, onDevice(chainOf([ADA])));
    const repairNow = rotation(boOut, { repairs: 1, previous: k1, seats: [ADA] });
    /* RED WHEN: a repair is believed while a retirement waits for its change of key, so the leaver keeps the newest key. */
    expect(refusal(() => applyFiling(boOut, repairNow, onDevice(chainOf([ADA]))))).toBe('no-retirement-since');
    /* Replayed with the repair refused at 7, the change of key Bo's leaving needs is still believed at 8. */
    const r1 = rotation(retired, { key: k1 }, 5);
    const filings = [
      claim(ADA, 1),
      claim(BO, 2),
      claim(CY, 3),
      retireFiling(three, { kind: 'retire', seat: CY.seat, threshold: 1 }),
      r1,
      boRetire,
      repairNow,
      rotation(boOut, { seats: [ADA], after: 6 }, 8)
    ];
    const replayed = directoryReplayed(CO, filings, LABEL, ACCOUNT, { approvals: 1, seatBar: 1, seats: [ADA.seat] });
    expect(replayed.refused.get(7)).toBe('no-retirement-since');
    expect(replayed.refused.has(8)).toBe(false);
    expect(replayed.dir.rotations?.map((x) => [x.version, x.epoch, x.after])).toEqual([
      [5, 1, 4],
      [8, 2, 6]
    ]);
    /* A repair is still wrapped to exactly the seats not retired. */
    expect(refusal(() => applyFiling(once, rotation(once, { repairs: 1, seats: [ADA] }), onDevice()))).toBe(
      'wraps-not-the-seats'
    );
  });

  it('a repair of the first key, when a read grant is taken away and nobody has retired, is believed at epoch 0 following no retirement', () => {
    /* RED WHEN: a repair needs an earlier change of key, so a company whose key never changed cannot take a read grant away. */
    const repaired = applyFiling(
      three,
      rotation(three, { repairs: 0, after: 0, seats: [ADA, BO, CY] }),
      onDevice(everyone)
    );
    expect(repaired.rotations?.map((x) => [x.epoch, x.repairs ?? null, x.after])).toEqual([[1, 0, 0]]);
    /* RED WHEN: a repair at epoch 0 may name a retirement it does not follow. */
    expect(
      refusal(() =>
        applyFiling(three, rotation(three, { repairs: 0, after: 3, seats: [ADA, BO, CY] }), onDevice(everyone))
      )
    ).toBe('no-retirement-since');
    /* RED WHEN: a repair at epoch 0 is believed while a retirement waits for its change of key. */
    expect(refusal(() => applyFiling(retired, rotation(retired, { repairs: 0, after: 0 }), onDevice()))).toBe(
      'no-retirement-since'
    );
    /* RED WHEN: a change of key that is no repair follows no retirement now that `after` may be 0. */
    expect(
      refusal(() => applyFiling(three, rotation(three, { after: 0, seats: [ADA, BO, CY] }), onDevice(everyone)))
    ).toBe('no-retirement-since');
  });

  it("a change of key that replaces an older key than the newest is believed only once every newer change's filer is retired and off the chain", () => {
    const k1 = newSymmetricKey();
    /* Bo changed the key at version 5, then was retired at version 6. */
    const byBo = applyFiling(retired, rotation(retired, { by: BO, key: k1 }), onDevice());
    const retireBo = retireFiling(byBo, { kind: 'retire', seat: BO.seat, threshold: 1 });
    const boOut = applyFiling(byBo, retireBo, onDevice(chainOf([ADA])));
    const fromZero = rotation(boOut, { seats: [ADA], after: 6, replaces: 0 });
    /* RED WHEN: a seat that does not hold the newest key cannot change the key once the seat that changed it is removed. */
    const after = applyFiling(boOut, fromZero, onDevice(chainOf([ADA])));
    expect(after.rotations?.map((x) => [x.epoch, x.replaces ?? null, x.by])).toEqual([
      [1, null, BO.seat],
      [2, 0, ADA.seat]
    ]);
    /* RED WHEN: it is believed while the account still holds the seat that made the change it passes over. */
    expect(refusal(() => applyFiling(boOut, fromZero, onDevice(stayed)))).toBe('replaces-a-change-still-held');
    expect(
      refusal(() =>
        applyFiling(boOut, fromZero, {
          label: LABEL,
          account: ACCOUNT,
          chain: null,
          now: { approvals: 1, seatBar: 1, seats: [ADA.seat, BO.seat] }
        })
      )
    ).toBe('replaces-a-change-still-held');
    /* RED WHEN: it is believed when the change it passes over was made by a seat that stays. */
    const byAda = applyFiling(retired, rotation(retired, { key: k1 }), onDevice());
    const boOutAfterAda = applyFiling(
      byAda,
      retireFiling(byAda, { kind: 'retire', seat: BO.seat, threshold: 1 }),
      onDevice(chainOf([ADA]))
    );
    expect(
      refusal(() =>
        applyFiling(
          boOutAfterAda,
          rotation(boOutAfterAda, { seats: [ADA], after: 6, replaces: 0 }),
          onDevice(chainOf([ADA]))
        )
      )
    ).toBe('replaces-a-change-still-held');
    /* Dan seated too; Cy retired at 5; Bo changed the key at 6; Dan retired at 7; Bo is off the chain and never retired. */
    const DAN = seatOf('dan', 8);
    const all4 = chainOf([ADA, BO, CY, DAN]);
    const four = applyFiling(three, claim(DAN, 4), { label: LABEL, account: ACCOUNT, chain: all4 });
    const cyOut4 = applyFiling(
      four,
      retireFiling(four, { kind: 'retire', seat: CY.seat, threshold: 1 }),
      onDevice(chainOf([ADA, BO, DAN]))
    );
    const boChanged = applyFiling(
      cyOut4,
      rotation(cyOut4, { by: BO, seats: [ADA, BO, DAN], after: 5 }),
      onDevice(chainOf([ADA, BO, DAN]))
    );
    const danOut = applyFiling(
      boChanged,
      retireFiling(boChanged, { kind: 'retire', seat: DAN.seat, threshold: 1 }),
      onDevice(chainOf([ADA, BO]))
    );
    /* RED WHEN: it is believed when the change it passes over was filed by a seat off the chain whose retirement the directory never took. */
    expect(
      refusal(() =>
        applyFiling(danOut, rotation(danOut, { seats: [ADA, BO], after: 7, replaces: 0 }), onDevice(chainOf([ADA])))
      )
    ).toBe('replaces-a-change-still-held');
    /* RED WHEN: it may name the newest key, a key not yet made, or be a repair */
    expect(
      refusal(() =>
        applyFiling(boOut, rotation(boOut, { seats: [ADA], after: 6, replaces: 1 }), onDevice(chainOf([ADA])))
      )
    ).toBe('not-the-next-epoch');
    expect(
      refusal(() =>
        applyFiling(boOut, rotation(boOut, { seats: [ADA], after: 6, replaces: 2 }), onDevice(chainOf([ADA])))
      )
    ).toBe('not-the-next-epoch');
    expect(
      refusal(() =>
        applyFiling(
          boOut,
          rotation(boOut, { seats: [ADA], after: 6, replaces: 0, repairs: 1 }),
          onDevice(chainOf([ADA]))
        )
      )
    ).toBe('not-the-next-epoch');
    /* RED WHEN: a replaced epoch that is no whole number from 0 is taken. */
    expect(
      refusal(() =>
        applyFiling(boOut, rotation(boOut, { seats: [ADA], after: 6, replaces: -1 }), onDevice(chainOf([ADA])))
      )
    ).toBe('not-a-change');
    expect(
      refusal(() =>
        applyFiling(boOut, rotation(boOut, { seats: [ADA], after: 6, replaces: '0' }), onDevice(chainOf([ADA])))
      )
    ).toBe('not-a-change');
    /* RED WHEN: it skips the other rules of a change of key: it still follows a retirement. */
    expect(
      refusal(() =>
        applyFiling(boOut, rotation(boOut, { seats: [ADA], after: 4, replaces: 0 }), onDevice(chainOf([ADA])))
      )
    ).toBe('no-retirement-since');
    /* Replayed from every filing as each version was anchored (Bo held until his removal was carried, just before his retirement at 6), the change from epoch 0 is believed at 7. */
    const filings = [
      claim(ADA, 1),
      claim(BO, 2),
      claim(CY, 3),
      retireFiling(three, { kind: 'retire', seat: CY.seat, threshold: 1 }),
      rotation(retired, { by: BO, key: k1 }, 5),
      retireBo,
      fromZero
    ];
    const replayed = directoryReplayed(CO, filings, LABEL, ACCOUNT, undefined, (v: number) => ({
      approvals: 1,
      seatBar: 1,
      seats: v < 6 ? [ADA.seat, BO.seat] : [ADA.seat]
    }));
    expect([...replayed.refused]).toEqual([]);
    expect(replayed.dir.rotations?.map((x) => [x.version, x.epoch, x.replaces ?? null])).toEqual([
      [5, 1, null],
      [7, 2, 0]
    ]);
  });

  it('a seat sealed under a later company key is believed from the list of keys this device holds', () => {
    const later = newSymmetricKey();
    const DEE = seatOf('dee', 9);
    const deesLater = entryFor({
      person: 'dee',
      committeeKey: DEE.committeeKey,
      statement: DEE.statement,
      opening: DEE.opening,
      signingSecret: DEE.signing.secret,
      viewingKey: later
    });
    const filings = [claim(ADA, 1), claim(BO, 2), claimOf(deesLater, 3)];
    const both = asAMember(
      proofsOpenedWith(CO, [VIEWING, later]),
      leafOfTheContract,
      FOUNDING,
      onTheChain,
      invitedLeafOfTheTestChain,
      proposalMadeByHere
    );
    /* RED WHEN: only the first key is tried, so a seat seated after the key changed is never believed. */
    expect(believedWith(CO, filings, LABEL, ACCOUNT, both).seats.map((x) => x.person)).toEqual(['ada', 'bo', 'dee']);
    /* Holding the earlier key alone, the device cannot open it. */
    expect(replayedWith(CO, filings, LABEL, ACCOUNT, asMember()).refused.get(3)).toBe('entry-not-opened');
  });
});

describe('A DEVICE THAT READS THE DIRECTORY AGAIN REPLAYS ONLY WHAT FOLLOWS THE NEWEST VERSION ANCHORED', () => {
  const whileSeated: AccountHeld = { approvals: 1, seatBar: 1, seats: [ADA.seat, BO.seat] };
  /* From version 3, the one that retires Bo, the carry has taken his leaf off the account. */
  const atAnchor = (v: number): AccountHeld => (v >= 3 ? { ...whileSeated, seats: [ADA.seat] } : whileSeated);
  const holders = {
    seats: [ADA.seat, BO.seat],
    approvals: 1,
    signerRoot: '00'.repeat(32) as Hex,
    signers: [ADA.seat as Hex, BO.seat as Hex]
  };
  const retireBo = (version: number) =>
    retireFiling(
      { ...emptyDirectory(CO), version: version - 1 },
      { kind: 'retire', seat: BO.seat, threshold: 1 },
      version
    );
  /* A change of the company's key that skips an epoch: filed, and refused by every device. */
  const skippedEpoch = (version: number) => {
    const key = newSymmetricKey();
    return signedAsIs(
      { ...emptyDirectory(CO), version: version - 1 },
      {
        kind: 'rotate',
        epoch: 2,
        keyCheck: keyCheckOf(CO, 2, key),
        after: 3,
        wraps: copiesOf(key, [ADA]),
        previous: sealedPrevious(key, VIEWING),
        previousPayKey: VIEWING,
        waiting: []
      },
      [ADA],
      version
    );
  };
  const FILINGS = [claim(ADA, 1), claim(BO, 2), retireBo(3), skippedEpoch(4), claim(CY, 5)];
  /** A device's read of `filings`, the company's records anchoring versions 1 to `anchored` as `anchors` names them. */
  const readWith = (
    filings: readonly DirectoryFiling[],
    anchored: number,
    kept?: DirectoryReplaysKept,
    o: {
      anchors?: readonly DirectoryFiling[];
      given?: (d: DirectoryBelieved) => void;
      heldAt?: (v: number) => AccountHeld;
      leaves?: typeof leavesOfTheContract;
      founding?: string | null;
      viewingKey?: Hex;
      entries?: RetiredOnChain;
    } = {}
  ) => {
    const anchors = o.anchors ?? filings;
    const leaf = (v: number) => ({
      version: v,
      digest: directoryEntry(anchors[v - 1]!).digest,
      filedBy: ADA.signing.publicKey,
      batch: 0,
      dirVersion: v
    });
    const versions = Array.from({ length: anchored }, (_, i) => i + 1);
    const records: RecordsHeldHere = {
      head: '11'.repeat(32),
      reached: GENESIS,
      stopped: null,
      asked: { records: new Set<string>(), kinds: new Set<string>() },
      history: new Map([[recordKeyOf(DIRECTORY), versions.map(leaf)]]),
      notYetAnchored: [],
      directory: new Map(versions.map((v) => [v, { digest: leaf(v).digest, batch: 0, held: holders }])),
      held: (v: number) => (v <= anchored ? (o.heldAt?.(v) ?? atAnchor(v)) : undefined)
    };
    return directoryWithItsRecordsHere({
      accountId: CO,
      label: LABEL,
      viewingKey: o.viewingKey ?? VIEWING,
      filings: async () => filings,
      attested: async () => [],
      leaves: o.leaves ?? leavesOfTheContract,
      retiredOnChain: async (seats: readonly string[]) =>
        new Map(seats.map((s) => [s, (o.entries ?? carriedIn(filings))(s)] as const)),
      proposalIdentity: proposalIdentityOfTheContract,
      invitedSeats: invitedSeatsOfTheTestChain,
      anchored: async (d) => {
        o.given?.(d);
        return records;
      },
      holders: async () => holdersRead(o.founding === undefined ? FOUNDING : o.founding),
      ...(kept === undefined ? {} : { kept })
    });
  };
  /** A store that keeps nothing: every read replays from version 1, as a full replay. */
  const keepsNothing: DirectoryReplaysKept = { longest: () => null, keep: () => undefined };
  /** What a read answers: the directory, what it refused, what was passed over, and the directory at each version. */
  const answers = (here: Awaited<ReturnType<typeof readWith>>) => ({
    dir: here.dir,
    refusedAt: [...here.refusedAt!],
    passedOver: here.passedOver,
    at: Array.from({ length: here.dir.version + 2 }, (_, v) => here.at(v)),
    atAsServed: Array.from({ length: here.dir.version + 1 }, (_, v) => here.at(v, () => undefined)?.dir)
  });

  it('A READ GOING ON FROM WHAT IT KEPT ANSWERS AS A FULL REPLAY, A REFUSED CHANGE OF THE KEY AMONG THE VERSIONS KEPT', async () => {
    const full = answers(await readWith(FILINGS, 4, keepsNothing));
    expect(full.refusedAt).toContain(4);
    expect(full.dir.seats.find((x) => x.seat === BO.seat)?.retired).not.toBeNull();
    const kept = directoryReplaysInMemory();
    let found = 0;
    const counted: DirectoryReplaysKept = {
      longest: (c, j, m) => {
        const k = kept.longest(c, j, m);
        if (k !== null) found += 1;
        return k;
      },
      keep: kept.keep
    };
    await readWith(FILINGS, 4, counted);
    const before = found;
    const again = answers(await readWith(FILINGS, 4, counted));
    /* RED WHEN: a read never looks for a replay it kept, so every read replays the whole directory again. */
    expect(found).toBeGreaterThan(before);
    /* RED WHEN: a replay kept loses what it refused, applied or passed over, so a read going on from it answers otherwise. */
    expect(again).toEqual(full);
  });

  it('A READ REPLAYS NOTHING AT OR BELOW THE NEWEST VERSION ANCHORED THAT IT KEPT, AND APPLIES EVERY FILING ABOVE IT', async () => {
    const kept = directoryReplaysInMemory();
    await readWith(FILINGS, 4, kept);
    /* A mark only a kept replay carries: a seat no filing names, put in every replay kept. */
    const marked = {
      seat: 'ab'.repeat(32),
      person: 'kept',
      signingKey: 'cd'.repeat(32) as Hex,
      wrappingKey: 'ef'.repeat(32) as Hex,
      role: null,
      retired: null
    };
    const marking: DirectoryReplaysKept = {
      longest: (c, j, m) => {
        const k = kept.longest(c, j, m);
        return k === null
          ? null
          : { ...k, state: { ...k.state, dir: { ...k.state.dir, seats: [...k.state.dir.seats, marked] } } };
      },
      keep: () => undefined
    };
    let given: DirectoryBelieved | undefined;
    const here = await readWith(FILINGS, 4, marking, {
      given: (d) => {
        given = d;
      }
    });
    /* RED WHEN: a filing at or below the newest version anchored is replayed again although a replay of it was kept. */
    expect(here.dir.seats.map((x) => x.seat)).toContain(marked.seat);
    /* RED WHEN: the directory as served, before the records are read, is replayed again although nothing in it changed. */
    expect(given!.dir.seats.map((x) => x.seat)).toContain(marked.seat);
    /* RED WHEN: a filing above the newest version anchored is answered from the kept replay instead of applied. */
    expect(here.dir.seats.map((x) => x.seat)).toContain(CY.seat);
    expect(here.dir.version).toBe(5);
  });

  it('A DIRECTORY SERVED WITH OTHER BYTES AT A VERSION KEPT IS NEVER ANSWERED FROM WHAT WAS KEPT', async () => {
    const kept = directoryReplaysInMemory();
    await readWith(FILINGS, 4, kept);
    /* Version 3 retires Bo at another threshold, and the records anchor those bytes; every entry is the same. */
    const otherTerms = retireFiling(
      { ...emptyDirectory(CO), version: 2 },
      { kind: 'retire', seat: BO.seat, threshold: 2 },
      3
    );
    const other = [FILINGS[0]!, FILINGS[1]!, otherTerms, ...FILINGS.slice(3)];
    const full = answers(await readWith(other, 4, keepsNothing));
    expect(full.dir.seats.find((x) => x.seat === BO.seat)).toMatchObject({ retired: true });
    /* RED WHEN: a replay kept is gone on from for a version served with other bytes, so the directory holds a change nobody filed. */
    expect(answers(await readWith(other, 4, kept))).toEqual(full);
  });

  it('A VERSION ANCHORED UNDER OTHER HOLDERS IS NEVER ANSWERED FROM A REPLAY KEPT UNDER THE FIRST', async () => {
    const kept = directoryReplaysInMemory();
    await readWith(FILINGS, 4, kept);
    /* From version 3 the records name an account still holding Bo: his retirement at 3 is not believed, nor the change of key at 4. */
    const two = {
      o: { heldAt: (v: number) => (v >= 3 ? { approvals: 2, seatBar: 2, seats: [ADA.seat, BO.seat] } : atAnchor(v)) }
    };
    const full = answers(await readWith(FILINGS, 4, keepsNothing, two.o));
    expect(full.refusedAt).toContain(4);
    /* RED WHEN: who held the account as each version was anchored is left out of what a kept replay is matched by. */
    expect(answers(await readWith(FILINGS, 4, kept, two.o))).toEqual(full);
    /* Versions 3 and 4 not anchored: judged against the chain now, never as a kept replay judged them as anchored. */
    expect(answers(await readWith(FILINGS, 2, kept))).toEqual(answers(await readWith(FILINGS, 2, keepsNothing)));
  });

  it('A JUDGE GIVEN OTHER LEAVES, OTHER KEYS OR NO FOUNDING SEAT IS NEVER ANSWERED FROM A REPLAY KEPT UNDER THE FIRST', async () => {
    const kept = directoryReplaysInMemory();
    await readWith(FILINGS, 4, kept);
    /* The worker says Bo's opening makes Ada's leaf. */
    const crossed = async (os: readonly SeatOpening[]) =>
      os.map((o) => (o.publicKey === BO.opening.publicKey ? ADA.seat : leafOfTheContract(o)));
    /* RED WHEN: the leaf this device worked out for an entry's opening is left out of what a kept replay is matched by. */
    expect(answers(await readWith(FILINGS, 4, kept, { leaves: crossed }))).toEqual(
      answers(await readWith(FILINGS, 4, keepsNothing, { leaves: crossed }))
    );
    /* RED WHEN: the founding seat the wallet read is left out of what a kept replay is matched by, so an uninvited entry is believed. */
    expect((await readWith(FILINGS, 4, kept, { founding: null })).dir.seats).toEqual([]);
    /* RED WHEN: the keys this device opens entries with are left out of what a kept replay is matched by. */
    expect((await readWith(FILINGS, 4, kept, { viewingKey: '6f'.repeat(32) as Hex })).dir.seats).toEqual([]);
  });

  it('A RETIREMENT THE ACCOUNT RECORDED ONLY AFTER A READ WAS KEPT IS NEVER ANSWERED FROM THAT READ', async () => {
    const kept = directoryReplaysInMemory();
    const bosRetirement = async (o: { entries?: RetiredOnChain }) =>
      (await readWith(FILINGS, 4, kept, o)).dir.seats.find((x) => x.seat === BO.seat)?.retired;
    expect(await bosRetirement({ entries: () => null })).toBeNull();
    /* RED WHEN: what the account recorded for a retirement is left out of what a kept replay is matched by. */
    expect(await bosRetirement({})).toBe(true);
  });

  it('AT EVERY VERSION, A READ GOING ON FROM WHAT IT KEPT ANSWERS AS THE DIRECTORY REPLAYED FROM VERSION 1', async () => {
    const kept = directoryReplaysInMemory();
    const heldAt = (v: number) => (v >= 3 ? { approvals: 2, seatBar: 2, seats: [ADA.seat] } : atAnchor(v));
    await readWith(FILINGS, 4, kept, { heldAt });
    const here = await readWith(FILINGS, 4, kept, { heldAt });
    const now = { approvals: 1, seatBar: 1, seats: [ADA.seat, BO.seat, CY.seat] };
    const asAnchored = (v: number) => (v <= 4 ? heldAt(v) : undefined);
    /* RED WHEN: a read answers otherwise than the directory replayed from version 1 against who held the account as each was anchored. */
    expect(here.dir).toEqual(believedDirectory(CO, FILINGS, LABEL, ACCOUNT, now, asAnchored));
    for (let v = 0; v <= FILINGS.length; v += 1) {
      /* RED WHEN: the directory at an earlier version is not the first `v` filings replayed, or is answered for another version. */
      expect(here.at(v)?.dir, `version ${v}`).toEqual(
        believedDirectory(CO, FILINGS.slice(0, v), LABEL, ACCOUNT, now, asAnchored)
      );
      /* RED WHEN: the directory at a version judged against the chain now is answered as judged against the records, or the other way. */
      expect(here.at(v, () => undefined)?.dir, `version ${v} as served`).toEqual(
        believedDirectory(CO, FILINGS.slice(0, v), LABEL, ACCOUNT, now)
      );
      expect(here.at(v)?.digests).toEqual(FILINGS.slice(0, v).map((f) => directoryEntry(f).digest));
    }
    expect(here.at(FILINGS.length + 1)).toBeNull();
    expect(here.at(-1)).toBeNull();
  });

  it('A DIRECTORY SERVED SHORT OF A VERSION THE RECORDS ANCHOR STILL THROWS AFTER A READ OF IT WAS KEPT', async () => {
    const kept = directoryReplaysInMemory();
    await readWith(FILINGS, 4, kept);
    /* RED WHEN: a read answers from a replay kept of the whole directory while the service withholds a version the records anchor. */
    await expect(readWith(FILINGS.slice(0, 3), 4, kept, { anchors: FILINGS })).rejects.toThrow(
      /served without version 4, which the company's records anchor/u
    );
    /* RED WHEN: a version served with other bytes than the records anchor is believed from what was kept. */
    await expect(readWith([...FILINGS.slice(0, 3), retireBo(4)], 4, kept, { anchors: FILINGS })).rejects.toThrow(
      /served with other bytes at version 4/u
    );
  });
});

describe('A SEAT IS BELIEVED ONLY WITH THE RIGHTS ITS ROLE GIVES, AND COUNTED AS APPROVING ONLY WHERE THEY LET IT', () => {
  const VAULT = '9a'.repeat(32) as Hex;
  /** Fay invited at `role` on `vaults`, her leaf made at `scope`. */
  const fayAt = (role: SeatInvitationTerms['role'], scope: Hex, vaults?: readonly Hex[]) => {
    const fay = seatOf('fay', 8, LABEL, 8, scope);
    const invited = invitationFor('fay', { leaf: fay.seat as Hex, role, ...(vaults === undefined ? {} : { vaults }) });
    return entryFor({ ...fay, person: 'fay', signingSecret: fay.signing.secret, invited });
  };
  const replay = (entry: DirectoryEntry) =>
    directoryReplayed(CO, [claim(ADA, 1), claim(BO, 2), claimOf(entry, 3)], LABEL, ACCOUNT);

  it('an approver whose leaf commits to every right is not believed', () => {
    /* RED WHEN: an approver seated with allVaults() is believed, and counted as approving every vault's runs. */
    expect(replay(fayAt('approver', ALL_VAULTS)).refused.get(3)).toBe('rights-not-the-roles');
    expect(replay(fayAt('initiator', scopeOfRole('approver'))).refused.get(3)).toBe('rights-not-the-roles');
  });

  it("an approver seated at its role's rights is believed and counted on every vault, and the founding seat with every right", () => {
    /* RED WHEN: a seat's count is not read from its own rights, or the founding seat is not counted on every vault. */
    const replayed = replay(fayAt('approver', scopeOfRole('approver')));
    expect(replayed.refused.get(3)).toBeUndefined();
    const rights = Object.fromEntries(replayed.dir.seats.map((x) => [x.person, x.rights]));
    expect(rights['ada']).toBe(EVERY_RIGHT);
    expect(rights['bo']).toBe(EVERY_RIGHT);
    expect(rights['fay']).toEqual({ every: false, mayApprove: true, everyVault: true, onVaults: [] });
  });

  it('a seat scoped to one vault is counted on that vault only, and an initiator on none', () => {
    /* RED WHEN: a seat scoped to one vault is counted as approving every vault, or an initiator is counted as approving at all. */
    const one = replay(fayAt('approver', scopeOfRole('approver', [VAULT]), [VAULT]));
    expect(one.dir.seats.find((x) => x.person === 'fay')?.rights).toEqual({
      every: false,
      mayApprove: true,
      everyVault: false,
      onVaults: [VAULT]
    });
    const raiser = replay(fayAt('initiator', rightsScopeOf(rightsOfRole('initiator'))));
    expect(raiser.dir.seats.find((x) => x.person === 'fay')?.rights).toMatchObject({ mayApprove: false });
  });

  it("a reader role's invitation, signed by a seat, seats nobody", () => {
    /* RED WHEN: a limited or accountant seat is entered with a leaf on the chain. */
    const fay = seatOf('fay', 8);
    const terms: SeatInvitationTerms = {
      company: CO,
      invitation: sha('a reader invitation'),
      person: 'fay',
      name: 'fay',
      role: 'limited',
      leaf: fay.seat as Hex
    };
    const reader = {
      terms,
      signedBy: FOUNDER.publicKey,
      signature: sign(seatInvitationMessage(terms), FOUNDER.secret)
    };
    expect(
      replay(entryFor({ ...fay, person: 'fay', signingSecret: fay.signing.secret, invited: reader })).refused.get(3)
    ).toBe('reader-not-seated');
  });

  it("the server, which opens no entry, holds no seat's rights", () => {
    /* RED WHEN: a seat's rights are kept where the service could read or send them. */
    const kept = atTheServer(emptyDirectory(CO), claim(ADA, 1), {
      label: LABEL,
      account: ACCOUNT,
      chain: chainOf([ADA])
    });
    expect(kept.seats[0]).not.toHaveProperty('rights');
  });
});
