import { identityFromSecret } from 'midnight-identity';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { signDirectoryEntry, signRecordsKey } from 'midnight-identity/profile/records-key';
import { type Hex, newSigningKeypair } from 'vaults-core/core/crypto.js';
import { WITNESSED_AS } from 'vaults-core/midnight/record-manifest.js';
import {
  type AccountHeld,
  actingSeatOf,
  type ChainHolders,
  type Directory,
  type DirectoryEntry,
  type DirectoryFiling,
  filerSeatIn,
  filerSeatOf,
  filingRefusalOf,
  MAY_FILE,
  mayFile,
  signerSeatOf,
  vaultRecordKey
} from 'vaults-core/midnight/seat-directory.js';
import { seatsWithAnotherRecordsKey } from 'vaults-core/midnight/seat-records-keys.js';
import { accountAddressFrom } from 'vaults-core/testing/branded-ids.js';
import { seatOpenedFor } from 'vaults-web-shared/testing/directory-seats.js';
import { leaversStatementIn } from 'vaults-web-shared/vault-page-doors.js';
import { describe, expect, it } from 'vitest';

import {
  ACCOUNT,
  ADA,
  applyFiling,
  atTheServer,
  believedDirectory,
  BO,
  carriedOnChain,
  chainOf,
  claim,
  claimOf,
  CO,
  CY,
  directoryReplayed,
  entryFor,
  LABEL,
  ONLY_ON_CHAIN,
  refusal,
  retireFiling,
  type Seat,
  seatOf,
  withAll
} from './seat-directory.test-support.js';

describe("A RETIREMENT IS BELIEVED ONLY AS THE CHAIN RECORDED IT WHEN IT CARRIED THE SEAT'S REMOVAL", () => {
  const dir = withAll([ADA, BO, CY], 2);
  /* The chain as it files the retirement: the carry took Cy's leaf off the account. */
  const chain = chainOf([ADA, BO], 2, [CY]);
  const retireCy = { kind: 'retire' as const, seat: CY.seat, threshold: 2 };
  const ctx = { label: LABEL, account: ACCOUNT, chain };

  it('a retirement whose digest the chain recorded is made, with no signature on it', () => {
    const after = applyFiling(dir, retireFiling(dir, retireCy), ctx);
    /* RED WHEN: a retirement the chain recorded is refused for want of the seats' signatures. */
    expect(after.seats.find((s) => s.seat === CY.seat)!.retired).toBe(true);
  });

  it("REFUSES a retirement the chain never recorded, one whose terms are not the recorded ones, and a seat retired twice; believes one below the chain's bar as recorded", () => {
    /* RED WHEN: a retirement no removal the chain carried names is believed. */
    const adaOff = { ...ctx, chain: chainOf([BO, CY], 2, [ADA]) };
    expect(
      refusal(() =>
        applyFiling(dir, retireFiling(dir, { ...retireCy, seat: ADA.seat }, dir.version + 1, false), adaOff)
      )
    ).toBe('retirement-not-carried');
    const good = retireFiling(dir, retireCy);
    /* RED WHEN: a retirement is believed with a statement or a threshold other than the ones the chain's digest binds. */
    expect(refusal(() => applyFiling(dir, { ...good, change: { ...good.change, threshold: 3 } }, ctx))).toBe(
      'retirement-not-carried'
    );
    const { statement: _statement, ...withoutStatement } = good.change;
    expect(refusal(() => applyFiling(dir, { ...good, change: withoutStatement }, ctx))).toBe('retirement-not-carried');
    const retired = applyFiling(dir, good, ctx);
    /* RED WHEN: a seat already retired is retired again. */
    expect(refusal(() => applyFiling(retired, retireFiling(retired, { ...retireCy, threshold: 3 }), ctx))).toBe(
      'seat-retired'
    );
    /* RED WHEN: a retirement the chain recorded is refused for its threshold, which only the approving devices judge. */
    const below = applyFiling(dir, retireFiling(dir, { ...retireCy, threshold: 1 }), ctx);
    expect(below.seats.find((s) => s.seat === CY.seat)!.retired).toBe(true);
  });
});

describe('A RETIREMENT IS NEVER APPLIED WHILE THE ACCOUNT HOLDS ITS SEAT, AS IT WAS ANCHORED OR AS IT IS FILED', () => {
  const claims = [claim(ADA, 1), claim(BO, 2), claim(CY, 3)];
  const three = withAll([ADA, BO, CY]);
  const retireCy = retireFiling(three, { kind: 'retire', seat: CY.seat, threshold: 2 });
  const holding = { approvals: 2, seatBar: 2, seats: [ADA.seat, BO.seat, CY.seat] };
  const off = { approvals: 2, seatBar: 2, seats: [ADA.seat, BO.seat] };

  it("REFUSES at the server, and on a device's replay, a retirement of a seat the account holds: its mark is an earlier removal's", () => {
    /* RED WHEN: the service files a retirement whose mark the chain holds while the account holds the seat again. */
    expect(
      refusal(() => applyFiling(three, retireCy, { label: LABEL, account: ACCOUNT, chain: chainOf([ADA, BO, CY], 2) }))
    ).toBe('seat-still-held');
    const replayed = directoryReplayed(CO, [...claims, retireCy], LABEL, ACCOUNT, undefined, (v) =>
      v === 4 ? holding : undefined
    );
    /* RED WHEN: a device applies a retirement anchored while the account held its seat. */
    expect(replayed.refused.get(4)).toBe('seat-still-held');
    expect(replayed.dir.seats.find((x) => x.seat === CY.seat)!.retired).toBeNull();
  });

  it('judges an anchored retirement by who held the account as it was anchored, never by who holds it now', () => {
    const replayed = believedDirectory(CO, [...claims, retireCy], LABEL, ACCOUNT, holding, (v) =>
      v === 4 ? off : undefined
    );
    /* RED WHEN: an anchored retirement is judged by the holders now, so a later event changes a version the replay keeps. */
    expect(replayed.seats.find((x) => x.seat === CY.seat)!.retired).toBe(true);
  });
});

describe("WHICH FILINGS A MEMBER'S DEVICE BELIEVES: BY A SEAT IT BELIEVES, WHOSE ROLE MAY FILE THEM, HELD BY THE ACCOUNT NOW", () => {
  const dir = withAll([ADA, BO]);
  const seated = chainOf([ADA, BO]).seats;
  const POOL = vaultRecordKey('ab'.repeat(32), 'pool');

  it('a seat seated now, on the committee, with a role that files it: believed', () => {
    expect(filingRefusalOf(dir, seated, ADA.signing.publicKey, 'pool', POOL)).toBeNull();
  });

  it('REFUSES a key with no entry, a seat that has left, and a role that may not file it; a seat whose key is on no committee files', () => {
    /* RED WHEN: a filing by a key no entry names is believed. */
    expect(filingRefusalOf(dir, seated, newSigningKeypair().publicKey, 'pool', POOL)).toBe('no-entry');
    /* RED WHEN: a version signed by a seat the account no longer holds is believed, with no retirement naming it. */
    const left = chainOf([ADA], 1, [BO]).seats;
    expect(filingRefusalOf(dir, left, BO.signing.publicKey, 'pool', POOL)).toBe('seat-not-seated');
    /* RED WHEN: a signer whose wallet key is not on the committee is refused: the committee holds only the super admins' keys. */
    expect(
      filingRefusalOf(dir, { ...seated, committee: [ADA.committeeKey] }, BO.signing.publicKey, 'pool', POOL)
    ).toBeNull();
    /* RED WHEN: a limited seat's filing is believed. */
    const limited = {
      ...dir,
      seats: dir.seats.map((s) => (s.seat === BO.seat ? { ...s, role: 'limited' as const } : s))
    };
    expect(filingRefusalOf(limited, seated, BO.signing.publicKey, 'pool', POOL)).toBe('role-may-not-file');
    expect(MAY_FILE.approver).not.toContain('run');
  });

  it("a one-off payment's record is filed by a seat that raises runs, and by no approver or limited seat", () => {
    const ONE_OFF = 'transfer:one_' + 'ab'.repeat(16);
    const as = (role: 'initiator' | 'approver' | 'limited') => ({
      ...dir,
      seats: dir.seats.map((s) => (s.seat === BO.seat ? { ...s, role } : s))
    });
    /* RED WHEN: a seat that may raise runs may not file the record a one-off payment is raised over. */
    expect(filingRefusalOf(as('initiator'), seated, BO.signing.publicKey, 'transfer', ONE_OFF)).toBeNull();
    /* RED WHEN: an approver or a limited seat may file a one-off payment's record, so one could be raised over its words. */
    expect(filingRefusalOf(as('approver'), seated, BO.signing.publicKey, 'transfer', ONE_OFF)).toBe(
      'role-may-not-file'
    );
    expect(filingRefusalOf(as('limited'), seated, BO.signing.publicKey, 'transfer', ONE_OFF)).toBe('role-may-not-file');
    expect(MAY_FILE.admin).toContain('transfer');
  });

  it("a retired seat files nothing more: what it filed is read only by its boundary at its removal's raise", () => {
    const retiredDir = {
      ...dir,
      seats: dir.seats.map((s) => (s.seat === BO.seat ? { ...s, retired: true as const } : s))
    };
    const left = chainOf([ADA], 1, [BO]).seats;
    /* RED WHEN: a retired seat's filing is believed by the directory alone, with no boundary worked out at its raise. */
    expect(filingRefusalOf(retiredDir, left, BO.signing.publicKey, 'pool', POOL)).toBe('past-its-boundary');
    expect(
      filingRefusalOf(
        retiredDir,
        left,
        BO.signing.publicKey,
        'nonce-secret',
        vaultRecordKey('ab'.repeat(32), 'nonce-secret')
      )
    ).toBe('past-its-boundary');
  });

  it('A DEVICE BELIEVES A RETIREMENT ONLY AS THE CHAIN RECORDED IT, AND THEN NOTHING MORE FILED BY ITS SEAT', () => {
    const claims = [claim(ADA, 1), claim(BO, 2), claim(CY, 3)];
    const three = withAll([ADA, BO, CY]);
    const now = { approvals: 2, seatBar: 2, seats: [ADA.seat, CY.seat] };
    const left = chainOf([ADA, CY], 2, [BO]).seats;
    /* RED WHEN: a retirement is believed though the chain recorded no removal of that seat with it. */
    const unrecorded = retireFiling(three, { kind: 'retire', seat: BO.seat, threshold: 2 }, 4, false);
    const replayed = believedDirectory(CO, [...claims, unrecorded], LABEL, ACCOUNT, now);
    expect(replayed.seats.find((x) => x.seat === BO.seat)!.retired).toBeNull();
    expect(filingRefusalOf(replayed, left, BO.signing.publicKey, 'pool', POOL)).toBe('seat-not-seated');
    /* As the chain recorded it, after the chain removed the seat, the retirement is believed and the seat files nothing more. */
    const carried = retireFiling(three, { kind: 'retire', seat: BO.seat, threshold: 2 });
    const retired = believedDirectory(CO, [...claims, carried], LABEL, ACCOUNT, now);
    /* RED WHEN: a retired seat's filing is believed by the directory, with no boundary at its raise. */
    expect(retired.seats.find((x) => x.seat === BO.seat)!.retired).toBe(true);
    expect(filingRefusalOf(retired, left, BO.signing.publicKey, 'pool', POOL)).toBe('past-its-boundary');
  });

  it('A CHANGE THE ANCHOR HOLDS IS COUNTED AGAINST WHO HELD THE ACCOUNT AS IT WAS ANCHORED; ONE ANCHORED WITH NOBODY KNOWN TO HOLD IT IS NOT BELIEVED', () => {
    const claims = [claim(ADA, 1), claim(BO, 2), claim(CY, 3)];
    const three = withAll([ADA, BO, CY]);
    const retireCy = retireFiling(three, { kind: 'retire', seat: CY.seat, threshold: 2 });
    const now = { approvals: 3, seatBar: 3, seats: [ADA.seat, CY.seat, ONLY_ON_CHAIN] };
    /* The account as it was anchored: the carry had taken Cy's leaf off it. */
    const then = { approvals: 2, seatBar: 2, seats: [ADA.seat, BO.seat] };
    /* RED WHEN: a change the anchor holds is judged against the approvals the account needs now, not as it was anchored. */
    expect(
      believedDirectory(CO, [...claims, retireCy], LABEL, ACCOUNT, now, (v) => (v === 4 ? then : undefined)).seats.find(
        (x) => x.seat === CY.seat
      )!.retired
    ).toBe(true);
    /* RED WHEN: a change anchored with nobody known to hold the account then is believed on the account now, or on anything. */
    expect(
      believedDirectory(CO, [...claims, retireCy], LABEL, ACCOUNT, then, (v) =>
        v === 4 ? null : undefined
      ).seats.find((x) => x.seat === CY.seat)!.retired
    ).toBeNull();
    /* RED WHEN: a claim a batch the fold cannot read may first name (null: not known) is believed on the account now. */
    expect(believedDirectory(CO, [...claims, retireCy], LABEL, ACCOUNT, then, () => null).seats).toEqual([]);
  });

  it('AN ANCHORED RETIREMENT THE CHAIN RECORDED IS BELIEVED WHATEVER APPROVALS ITS BATCH REQUIRED, AND AN ANCHORED CLAIM BY ITS OPENING', () => {
    const claims = [claim(ADA, 1), claim(BO, 2), claim(CY, 3)];
    const three = withAll([ADA, BO, CY]);
    const retireCy = retireFiling(three, { kind: 'retire', seat: CY.seat, threshold: 2 });
    /* The account as it was anchored: the carry had taken Cy's leaf off it. */
    const anchored = { approvals: 2, seatBar: 2, seats: [ADA.seat, BO.seat] };
    const asAnchored = (v: number) => (v <= 4 ? anchored : undefined);
    /* RED WHEN: an anchored retirement the chain recorded is refused. */
    expect(
      believedDirectory(CO, [...claims, retireCy], LABEL, ACCOUNT, undefined, asAnchored).seats.find(
        (x) => x.seat === CY.seat
      )!.retired
    ).toBe(true);
    /* RED WHEN: an anchored change's floor of approvals is the account's now: the threshold rose to 3 after it was anchored at 2. */
    expect(
      believedDirectory(
        CO,
        [...claims, retireCy],
        LABEL,
        ACCOUNT,
        { approvals: 3, seatBar: 3, seats: [ADA.seat, BO.seat] },
        asAnchored
      ).seats.find((x) => x.seat === CY.seat)!.retired
    ).toBe(true);
    /* RED WHEN: an anchored retirement the chain recorded is refused for the approvals its batch required: signed for 2, anchored at 3. */
    const atThree = (v: number) =>
      v <= 3 ? anchored : v === 4 ? { ...anchored, approvals: 3, seatBar: 3 } : undefined;
    expect(
      believedDirectory(CO, [...claims, retireCy], LABEL, ACCOUNT, undefined, atThree).seats.find(
        (x) => x.seat === CY.seat
      )!.retired
    ).toBe(true);
    /* RED WHEN: an anchored claim is refused though its opening proves its seat. */
    expect(believedDirectory(CO, claims, LABEL, ACCOUNT, undefined, asAnchored).seats.map((x) => x.seat)).toEqual([
      ADA.seat,
      BO.seat,
      CY.seat
    ]);
  });

  it('A DEVICE REPLAYING THE DIRECTORY LEAVES OUT AN ENTRY THE SERVER ADDED WITHOUT A VALID WALLET SIGNATURE', () => {
    const forged: DirectoryEntry = {
      ...BO.entry,
      statement: { ...BO.entry.statement, signingKey: newSigningKeypair().publicKey }
    };
    const filings: DirectoryFiling[] = [
      claim(ADA, 1),
      { company: CO, version: 2, change: { kind: 'claim', entry: forged } },
      claim(BO, 3)
    ];
    const believed = believedDirectory(CO, filings, LABEL, ACCOUNT);
    /* RED WHEN: the replay believes the server's entry, so the forged key could file records a device believes. */
    expect(believed.seats.map((s) => s.signingKey)).toEqual([ADA.signing.publicKey, BO.signing.publicKey]);
    /* RED WHEN: a gap in the versions served is replayed past. */
    expect(refusal(() => believedDirectory(CO, [claim(ADA, 1), claim(BO, 3)], LABEL, ACCOUNT))).toBe(
      'not-the-next-version'
    );
  });

  it('A SEAT WHOSE ENTRY NAMES ANOTHER WRAPPING KEY THAN THE RECORDS KEY ITS OWN WALLET ATTESTED IS REFUSED', () => {
    const identity = identityFromSecret(new Uint8Array(32).fill(1));
    const same = {
      committeeKey: ADA.committeeKey,
      statement: signRecordsKey(identity, LABEL, ACCOUNT, new Uint8Array(32).fill(101), ADA.seat)
    };
    const other = {
      committeeKey: ADA.committeeKey,
      statement: signRecordsKey(identity, LABEL, ACCOUNT, new Uint8Array(32).fill(55), ADA.seat)
    };
    const bos = {
      committeeKey: BO.committeeKey,
      statement: signRecordsKey(
        identityFromSecret(new Uint8Array(32).fill(2)),
        LABEL,
        ACCOUNT,
        new Uint8Array(32).fill(102),
        BO.seat
      )
    };
    expect([...seatsWithAnotherRecordsKey(dir, LABEL, ACCOUNT, [same, bos])]).toEqual([]);
    /* RED WHEN: a wrapping key the seat's wallet did not attest as its records key is believed. */
    expect([...seatsWithAnotherRecordsKey(dir, LABEL, ACCOUNT, [other, bos])]).toEqual([ADA.seat]);
    /* RED WHEN: a statement naming the entry's key outweighs another of the seat's own naming a different one. */
    expect([...seatsWithAnotherRecordsKey(dir, LABEL, ACCOUNT, [same, other, bos])]).toEqual([ADA.seat]);
    /* RED WHEN: a statement that does not verify counts: Ada is then left with none, and is refused. */
    expect([
      ...seatsWithAnotherRecordsKey(dir, LABEL, ACCOUNT, [
        { ...same, statement: { ...same.statement, signature: '00'.repeat(64) } },
        bos
      ])
    ]).toEqual([ADA.seat]);
  });

  it('A RECORDS-KEY STATEMENT FOR ANOTHER ACCOUNT CARRYING THIS LABEL DECIDES NOTHING HERE', () => {
    const identity = identityFromSecret(new Uint8Array(32).fill(1));
    const elsewhere = {
      committeeKey: ADA.committeeKey,
      statement: signRecordsKey(
        identity,
        LABEL,
        accountAddressFrom('ad'.repeat(32)),
        new Uint8Array(32).fill(101),
        ADA.seat
      )
    };
    const bos = {
      committeeKey: BO.committeeKey,
      statement: signRecordsKey(
        identityFromSecret(new Uint8Array(32).fill(2)),
        LABEL,
        ACCOUNT,
        new Uint8Array(32).fill(102),
        BO.seat
      )
    };
    /* RED WHEN: a statement Ada's wallet signed for another account is taken as hers on this one. */
    expect([...seatsWithAnotherRecordsKey(dir, LABEL, ACCOUNT, [elsewhere, bos])]).toEqual([ADA.seat]);
    /* The control: the same statement, checked for the account it was signed for, counts. */
    expect([...seatsWithAnotherRecordsKey(dir, LABEL, accountAddressFrom('ad'.repeat(32)), [elsewhere])]).not.toContain(
      ADA.seat
    );
  });

  it('EVERY SEAT IS CHECKED: ONE WITH NO STATEMENT, OR ONE ONLY UNDER ANOTHER KEY THAN SIGNED ITS ENTRY, IS REFUSED', () => {
    const same = {
      committeeKey: ADA.committeeKey,
      statement: signRecordsKey(
        identityFromSecret(new Uint8Array(32).fill(1)),
        LABEL,
        ACCOUNT,
        new Uint8Array(32).fill(101),
        ADA.seat
      )
    };
    /* RED WHEN: a seat with no records-key statement is believed. */
    expect([...seatsWithAnotherRecordsKey(dir, LABEL, ACCOUNT, [same])]).toEqual([BO.seat]);
    expect([...seatsWithAnotherRecordsKey(dir, LABEL, ACCOUNT, [])]).toEqual([ADA.seat, BO.seat]);
    /* RED WHEN: a statement the service made under a committee key it derives is taken as the seat's own. */
    const derived = identityFromSecret(new Uint8Array(32).fill(0x55));
    const notBos = {
      committeeKey: committeeKeyFor(derived, LABEL) as { tag: string; value: string },
      statement: signRecordsKey(derived, LABEL, ACCOUNT, new Uint8Array(32).fill(102), BO.seat)
    };
    expect([...seatsWithAnotherRecordsKey(dir, LABEL, ACCOUNT, [same, notBos])]).toEqual([BO.seat]);
    /* RED WHEN: a statement made for one seat counts for another: Bo's own wallet, naming his records key, but for Ada's seat. */
    const bosForAdasSeat = {
      committeeKey: BO.committeeKey,
      statement: signRecordsKey(
        identityFromSecret(new Uint8Array(32).fill(2)),
        LABEL,
        ACCOUNT,
        new Uint8Array(32).fill(102),
        ADA.seat
      )
    };
    expect([...seatsWithAnotherRecordsKey(dir, LABEL, ACCOUNT, [same, bosForAdasSeat])]).toEqual([BO.seat]);
  });
});

describe('WHO MAY FILE, ON THE SERVER: A SEAT THE ACCOUNT HOLDS NOW, AND NO ROLE JUDGED', () => {
  const dir = withAll([ADA, BO]);
  /** The chain read now: both seats' committee keys listed and both seats held. */
  const both = { committee: [ADA.committeeKey, BO.committeeKey], threshold: 2, seats: [ADA.seat, BO.seat] };
  it("only the signed-in person's own seat key, while the chain holds its seat, whatever the directory says of a retirement", () => {
    expect(typeof filerSeatOf(dir, both, 'ada', ADA.signing.publicKey)).toBe('object');
    /* RED WHEN: a filing signed by one person is accepted in another's session. */
    expect(filerSeatOf(dir, both, 'ada', BO.signing.publicKey)).toBe('no-entry');
    /* RED WHEN: a person with no entry may file. */
    expect(filerSeatOf(dir, both, 'cy', CY.signing.publicKey)).toBe('no-entry');
    const retired = { ...dir, seats: dir.seats.map((s) => (s.person === 'bo' ? { ...s, retired: true as const } : s)) };
    /* RED WHEN: the server stops a seat the chain holds because its directory names a retirement. */
    expect(typeof filerSeatOf(retired, both, 'bo', BO.signing.publicKey)).toBe('object');
  });

  it("judges no role: a limited seat files and relays at the server; a member's device judges the role", () => {
    const viewer = {
      ...dir,
      seats: dir.seats.map((s) => (s.person === 'bo' ? { ...s, role: 'limited' as const } : s))
    };
    /* RED WHEN: the server refuses a seat's filing, its anchoring or its relay for its role. */
    expect(typeof filerSeatOf(viewer, both, 'bo', BO.signing.publicKey)).toBe('object');
    expect(typeof signerSeatOf(viewer, both, BO.signing.publicKey)).toBe('object');
    expect(typeof filerSeatIn(viewer, BO.signing.publicKey)).toBe('object');
    expect(typeof actingSeatOf(viewer, both, 'bo', BO.signing.publicKey)).toBe('object');
    /* RED WHEN: a member's device stops judging the role: the limited seat's run is not believed there. */
    expect(filingRefusalOf(viewer, both, BO.signing.publicKey, 'run', 'k')).toBe('role-may-not-file');
  });

  it('only while the chain holds its seat now, whatever keys the committee lists - the rule a device reads by', () => {
    const notListed = { ...both, committee: [ADA.committeeKey] };
    const notHeld = { ...both, seats: [ADA.seat] };
    /* RED WHEN: the server refuses a filing by a seated signer whose wallet key is on no committee. */
    expect(typeof filerSeatOf(dir, notListed, 'bo', BO.signing.publicKey)).toBe('object');
    /* RED WHEN: the server keeps a filing by a seat the account no longer holds. */
    expect(filerSeatOf(dir, notHeld, 'bo', BO.signing.publicKey)).toBe('seat-not-seated');
    /* RED WHEN: a company with no account on a chain the server can read lets a seat file. */
    expect(filerSeatOf(dir, null, 'ada', ADA.signing.publicKey)).toBe('no-account');
    /* One rule: for a seat whose role may file, the server says of the filer what a device says of the filing. */
    for (const chain of [both, notListed, notHeld]) {
      for (const seat of [ADA, BO]) {
        const server = filerSeatOf(dir, chain, seat.person, seat.signing.publicKey);
        expect(typeof server === 'string' ? server : null).toBe(
          filingRefusalOf(dir, chain, seat.signing.publicKey, 'pool', 'k')
        );
      }
    }
  });
});

describe('A RETIREMENT NAMES THE APPROVALS ITS REMOVAL WAS RAISED AT', () => {
  it('A RETIREMENT COUNTED AGAINST NO APPROVALS AT ALL IS REFUSED BY ITS SHAPE', () => {
    const alone = withAll([ADA], 1);
    const retireAda = { kind: 'retire' as const, seat: ADA.seat, threshold: 0 };
    /* RED WHEN: a change counted against no approvals at all is filed. */
    expect(
      refusal(() => applyFiling(alone, retireFiling(alone, retireAda), { label: LABEL, account: ACCOUNT, chain: null }))
    ).toBe('not-a-change');
  });
});

describe('A RETIREMENT IS JUDGED BY THE DIGEST THE CHAIN RECORDED, NOT BY THE SEAT BAR', () => {
  /* Three seats at a threshold of two, the account storing a policy bar of three: a change of who is seated needs three. */
  const claims = [claim(ADA, 1), claim(BO, 2), claim(CY, 3)];
  const three = withAll([ADA, BO, CY], 2);
  const atTheBar: AccountHeld = { approvals: 2, seatBar: 3, seats: [ADA.seat, BO.seat] };
  const chain = chainOf([ADA, BO], 2, [CY], 3);
  const retireCy = { kind: 'retire' as const, seat: CY.seat, threshold: 2 };
  /* The account also seating a seat no entry names. */
  const four: AccountHeld = { ...atTheBar, seats: [...atTheBar.seats, ONLY_ON_CHAIN] };
  const chainOfFour: ChainHolders = {
    ...chain,
    seats: { ...chain.seats, seats: [...chain.seats.seats, ONLY_ON_CHAIN] }
  };
  /** What becomes of a change filed as version 4: judged against the account now, as the anchor holds it, on the chain's read, and at the service. */
  const now = (f: DirectoryFiling, held: AccountHeld = atTheBar) =>
    directoryReplayed(CO, [...claims, f], LABEL, ACCOUNT, held).refused.get(4);
  const anchored = (f: DirectoryFiling, held: AccountHeld = atTheBar) =>
    directoryReplayed(CO, [...claims, f], LABEL, ACCOUNT, undefined, (v) => (v === 4 ? held : undefined)).refused.get(
      4
    );
  const onChain = (f: DirectoryFiling, read: ChainHolders = chain) =>
    refusal(() => applyFiling(three, f, { label: LABEL, account: ACCOUNT, chain: read }));
  const atService = (f: DirectoryFiling, read: ChainHolders = chain) =>
    refusal(() => atTheServer(three, f, { label: LABEL, account: ACCOUNT, chain: read }));

  it("BELOW A HIGHER POLICY BAR, A RETIREMENT THE CHAIN RECORDED IS MADE ON EVERY BRANCH: ITS THRESHOLD IS THE APPROVING DEVICES'", () => {
    const f = retireFiling(three, retireCy);
    /* RED WHEN: a device or the service refuses a recorded retirement for its threshold, so a carried removal is never finished. */
    expect([now(f), anchored(f), onChain(f), atService(f)]).toEqual([undefined, undefined, 'applied', 'applied']);
    /* At the seat bar, and above it, the retirement the chain recorded is made on every branch, and the service files it. */
    const atThree = retireFiling(three, { ...retireCy, threshold: 3 });
    expect([
      now(atThree, four),
      anchored(atThree, four),
      onChain(atThree, chainOfFour),
      atService(atThree, chainOfFour)
    ]).toEqual([undefined, undefined, 'applied', 'applied']);
    expect(atService(retireFiling(three, { ...retireCy, threshold: 3 }), chainOf([ADA, BO], 2, [CY]))).toBe('applied');
  });

  it('A READ OF THE ACCOUNT WITHOUT ITS SEAT BAR STILL JUDGES A RETIREMENT BY ITS DIGEST ALONE', () => {
    const f = retireFiling(three, retireCy);
    const { seatBar: _now, ...noBar } = atTheBar;
    const { seatBar: _chain, ...chainWithNoBar } = chain;
    /* RED WHEN: a retirement waits on the seat bar, which its digest does not need. */
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a read missing its seat bar is the case under test.
    expect(now(f, noBar as AccountHeld)).toBeUndefined();
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a head missing its seat bar is the case under test.
    expect(anchored(f, noBar as AccountHeld)).toBeUndefined();
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a chain read missing its seat bar is the case under test.
    const noBarOnChain = chainWithNoBar as ChainHolders;
    expect([onChain(f, noBarOnChain), atService(f, noBarOnChain)]).toEqual(['applied', 'applied']);
  });
});

describe('TO THE SIGNERS, A SEAT WHOSE WALLET KEY IS ON THE COMMITTEE IS A SIGNER LIKE ANY OTHER', () => {
  /* Every seat here has its wallet key on the account's committee as the chain holds it: each is a super admin there. */
  const committee = [ADA.committeeKey, BO.committeeKey, CY.committeeKey];
  const held = (approvals: number, seated = [ADA.seat, BO.seat, CY.seat]): ChainHolders => ({
    seats: { committee: committee.map((k) => ({ ...k })), threshold: 2, seats: seated },
    approvals,
    seatBar: approvals
  });

  it('a retirement of a seat whose key is on the committee is made, and the committee stays as the chain holds it', () => {
    /* The carry took Cy's leaf off the account; his wallet key stays on the committee. */
    const chain = held(2, [ADA.seat, BO.seat]);
    const before = JSON.stringify(chain);
    const three = withAll([ADA, BO, CY], 2);
    const retireCy = retireFiling(three, { kind: 'retire', seat: CY.seat, threshold: 2 });
    /* RED WHEN: the signers' retirement of a seat is refused because the seat's key is on the committee. */
    const retired = applyFiling(three, retireCy, { label: LABEL, account: ACCOUNT, chain });
    expect(retired.seats.find((x) => x.seat === CY.seat)!.retired).toBe(true);
    /* The same changes, replayed on a member's device against the chain now, are believed. */
    const now: AccountHeld = { approvals: 2, seatBar: 2, seats: [ADA.seat, BO.seat] };
    const replayed = directoryReplayed(CO, [claim(ADA, 1), claim(BO, 2), claim(CY, 3), retireCy], LABEL, ACCOUNT, now);
    expect([...replayed.refused]).toEqual([]);
    expect(replayed.dir.seats.map((x) => [x.person, x.role, x.retired])).toEqual([
      ['ada', null, null],
      ['bo', 'admin', null],
      ['cy', 'admin', true]
    ]);
    /* What the signers changed is their own seats: the committee is the chain's, and nothing here holds or moves it. */
    expect(JSON.stringify(chain)).toBe(before);
    expect(Object.keys(retired).sort()).toEqual(['company', 'seats', 'version']);
  });

  it('a seat whose key is on the committee, with the role limited, files no run and anchors nothing', () => {
    const dir = withAll([ADA, BO]);
    const viewer = {
      ...dir,
      seats: dir.seats.map((s) => (s.seat === BO.seat ? { ...s, role: 'limited' as const } : s))
    };
    const bo = viewer.seats.find((s) => s.seat === BO.seat)!;
    /* Its entry's opening proved the very key the committee holds. */
    expect(bo.committeeKey?.value).toBe(BO.committeeKey.value.toLowerCase());
    /* RED WHEN: what a seat may file reads the super admin role, or its key on the committee, beside its signer role. */
    expect(filingRefusalOf(viewer, held(1).seats, BO.signing.publicKey, 'run', 'k')).toBe('role-may-not-file');
    expect(mayFile(bo)).toEqual([]);
    /* RED WHEN: a seat whose signer role files nothing may still anchor the company's records. */
    expect(mayFile(bo)).not.toContain(WITNESSED_AS);
  });
});

describe('A RETIRED SEAT GIVES UP ITS PERSON, WALLET AND RECORDS KEY, KEEPS ITS FILING KEY, AND ITS RETIREMENT KEEPS ITS OWN RECORDS-KEY STATEMENT', () => {
  /* Three seats at a seat bar of two; Bo leaves, with the last version of the pool he filed, version 3. */
  const POOL = vaultRecordKey('ab'.repeat(32), 'pool');
  const all = chainOf([ADA, BO, CY], 2);
  /* The chain as it files Bo's retirement: the carry took his leaf off the account. */
  const gone = chainOf([ADA, CY], 2, [BO]);
  const three = withAll([ADA, BO, CY], 2);
  const retireBo = { kind: 'retire', seat: BO.seat, threshold: 2 } as const;
  const boRetired = applyFiling(three, retireFiling(three, retireBo), {
    label: LABEL,
    account: ACCOUNT,
    chain: gone
  });
  /* Bo's own wallet at a new leaf, and Bo with a new wallet: who left, seated again. */
  const BO_AGAIN = seatOf('bo', 2, LABEL, 22);
  const BO_NEW_WALLET = seatOf('bo', 12);
  const claimOn = (dir: Directory, s: Seat | DirectoryEntry, seat = 'seat' in s ? s.seat : s.statement.seat) =>
    refusal(() =>
      applyFiling(dir, claimOf('entry' in s ? s.entry : s, dir.version + 1), {
        label: LABEL,
        account: ACCOUNT,
        chain: { ...all, seats: { ...all.seats, seats: [ADA.seat, CY.seat, seat] } }
      })
    );
  /** An entry for a new leaf of `n`'s wallet, naming the records key made from `records` and the filing key `filing`. */
  const enteredWith = (
    n: number,
    leaf: number,
    records: number,
    filing: { secret: Hex; publicKey: Hex }
  ): DirectoryEntry => {
    const identity = identityFromSecret(new Uint8Array(32).fill(n));
    const committeeKey = committeeKeyFor(identity, LABEL) as { tag: string; value: string };
    const { seat, opening } = seatOpenedFor(committeeKey, leaf);
    return entryFor({
      person: 'bo',
      committeeKey,
      opening,
      signingSecret: filing.secret,
      statement: signDirectoryEntry(identity, LABEL, ACCOUNT, new Uint8Array(32).fill(records), filing.publicKey, seat)
    });
  };
  const attested = (...seats: Seat[]) => seats.map((s) => ({ committeeKey: s.committeeKey, statement: s.records }));

  it('THE PERSON WHO LEFT IS SEATED AGAIN UNDER A NEW LEAF, WITH ANOTHER WALLET OR THE SAME ONE', () => {
    /* The control: while Bo holds his seat, neither claim is believed. */
    expect(claimOn(three, BO_NEW_WALLET)).toBe('person-has-a-seat');
    expect(claimOn(three, BO_AGAIN)).toBe('key-taken');
    /* RED WHEN: a retired seat still holds its person, so who left can never be seated again. */
    expect(claimOn(boRetired, BO_NEW_WALLET)).toBe('applied');
    /* RED WHEN: a retired seat still holds its records key: another wallet naming the same records key is refused. */
    expect(claimOn(boRetired, enteredWith(13, 23, 102, newSigningKeypair()))).toBe('applied');
    /* RED WHEN: a retired seat still holds its wallet or its records key, so the same wallet can never be seated again. */
    expect(claimOn(boRetired, BO_AGAIN)).toBe('applied');
    const again = applyFiling(boRetired, claim(BO_AGAIN, 5), {
      label: LABEL,
      account: ACCOUNT,
      chain: chainOf([ADA, CY, BO_AGAIN], 2, [BO])
    });
    expect(again.seats.find((x) => x.seat === BO_AGAIN.seat)).toMatchObject({
      person: 'bo',
      committeeKey: BO.committeeKey,
      retired: null
    });
    /* RED WHEN: seating the person again takes away the old seat's retirement, or judges the new seat's filings by the old seat's boundary. */
    expect(again.seats.find((x) => x.seat === BO.seat)!.retired).toBe(true);
    const now = chainOf([ADA, CY, BO_AGAIN], 2).seats;
    expect(filingRefusalOf(again, now, BO_AGAIN.signing.publicKey, 'pool', POOL)).toBeNull();
    expect(filingRefusalOf(again, now, BO.signing.publicKey, 'pool', POOL)).toBe('past-its-boundary');
  });

  it('A RETIRED SEAT KEEPS ITS FILING KEY: A NEW CLAIM REUSING IT IS REFUSED', () => {
    /* Bo's own wallet at a new leaf, filing under the key his retired seat filed under. */
    const reused = enteredWith(2, 24, 102, BO.signing);
    /* RED WHEN: a retired seat's filing key is released, so a new seat's versions would be judged as the retired seat's. */
    expect(claimOn(boRetired, reused)).toBe('key-taken');
  });

  it('A RETIRED SEAT KEEPS ITS LEAF: A CLAIM ON IT IS REFUSED, AND NO CHANGE NAMES IT AGAIN', () => {
    /* Bo's own wallet claims the very leaf it is leaving, under a new filing key, before the chain has removed it. */
    const filing = newSigningKeypair();
    const sameLeaf = entryFor({
      person: 'bo',
      committeeKey: BO.committeeKey,
      opening: BO.opening,
      signingSecret: filing.secret,
      statement: signDirectoryEntry(
        identityFromSecret(new Uint8Array(32).fill(2)),
        LABEL,
        ACCOUNT,
        new Uint8Array(32).fill(102),
        filing.publicKey,
        BO.seat
      )
    });
    /* RED WHEN: a retired seat's leaf is released, so the leaver's wallet enters it again and files past its boundary as a seat not retired. */
    expect(
      refusal(() => applyFiling(boRetired, claimOf(sameLeaf, 5), { label: LABEL, account: ACCOUNT, chain: all }))
    ).toBe('seat-taken');
    const replayed = directoryReplayed(
      CO,
      [claim(ADA, 1), claim(BO, 2), claim(CY, 3), retireFiling(three, retireBo), claimOf(sameLeaf, 5)],
      LABEL,
      ACCOUNT
    );
    expect(replayed.refused.get(5)).toBe('seat-taken');
    expect(replayed.dir.seats.filter((x) => x.seat === BO.seat).map((x) => [x.signingKey, x.retired])).toEqual([
      [BO.signing.publicKey, true]
    ]);
    /* The control: a change naming the retired leaf is refused, as one about a retired seat. */
    expect(
      refusal(() =>
        applyFiling(boRetired, retireFiling(boRetired, { kind: 'retire', seat: BO.seat, threshold: 2 }), {
          label: LABEL,
          account: ACCOUNT,
          chain: gone
        })
      )
    ).toBe('seat-retired');
  });

  it('ONCE THE ROSTER DROPS IT, A RETIRED SEAT IS JUDGED BY THE STATEMENT ITS RETIREMENT CARRIES, AND FILES NOTHING MORE', () => {
    /* The roster's next version has dropped Bo: it holds only Ada's and Cy's statements. */
    /* RED WHEN: a retired seat is judged by the roster's statements, which no longer hold its own, so its versions inside its boundary are refused. */
    expect([...seatsWithAnotherRecordsKey(boRetired, LABEL, ACCOUNT, attested(ADA, CY))]).toEqual([]);
    /* RED WHEN: while the roster and the retirement both hold a statement for the leaver, the roster's is read and not the retirement's. */
    const otherKey = signRecordsKey(
      identityFromSecret(new Uint8Array(32).fill(2)),
      LABEL,
      ACCOUNT,
      new Uint8Array(32).fill(55),
      BO.seat
    );
    expect([
      ...seatsWithAnotherRecordsKey(boRetired, LABEL, ACCOUNT, [
        ...attested(ADA, CY),
        { committeeKey: BO.committeeKey, statement: otherKey }
      ])
    ]).toEqual([]);
    /* RED WHEN: a retirement carrying a stale statement the leaver's own wallet once signed, naming another records key than its entry, is believed. */
    expect(
      refusal(() =>
        applyFiling(three, retireFiling(three, { ...retireBo, statement: otherKey }), {
          label: LABEL,
          account: ACCOUNT,
          chain: gone
        })
      )
    ).toBe('statement-not-the-leavers');
    /* RED WHEN: a retired seat whose kept statement names another records key than its entry is believed for its versions. */
    const otherKeyKept = {
      ...boRetired,
      seats: boRetired.seats.map((x) => (x.seat === BO.seat ? { ...x, retiredStatement: otherKey } : x))
    };
    expect([...seatsWithAnotherRecordsKey(otherKeyKept, LABEL, ACCOUNT, attested(ADA, BO, CY))]).toEqual([BO.seat]);
    const left = chainOf([ADA, CY], 2, [BO]).seats;
    /* RED WHEN: a retired seat's filing is believed by the directory alone, before its boundary at its raise is read. */
    expect(filingRefusalOf(boRetired, left, BO.signing.publicKey, 'pool', POOL)).toBe('past-its-boundary');
  });

  it("A RETIREMENT WITH NO STATEMENT RETIRES THE SEAT, AND NOTHING IT FILED IS BELIEVED; ONE THAT CARRIES ANOTHER'S IS REFUSED", () => {
    const { statement: _none, ...bare } = retireFiling(three, retireBo).change;
    carriedOnChain(bare);
    const without: DirectoryFiling = { company: CO, version: three.version + 1, change: bare };
    /* RED WHEN: a retirement carrying no statement keeps its seat from being retired, on a device or at the service. */
    const retired = applyFiling(three, without, { label: LABEL, account: ACCOUNT, chain: gone });
    expect(retired.seats.find((x) => x.seat === BO.seat)!.retired).toBe(true);
    expect(refusal(() => atTheServer(three, without, { label: LABEL, account: ACCOUNT, chain: gone }))).toBe('applied');
    /* RED WHEN: a seat retired with no statement has its versions inside the boundary believed. */
    expect(retired.seats.find((x) => x.seat === BO.seat)!.retiredStatement).toBeUndefined();
    expect([...seatsWithAnotherRecordsKey(retired, LABEL, ACCOUNT, attested(ADA, BO, CY))]).toEqual([BO.seat]);
    /* RED WHEN: a seat whose entry never proved a wallet key cannot be retired. */
    const unproved = {
      ...three,
      seats: three.seats.map((x) => (x.seat === BO.seat ? { ...x, committeeKey: undefined } : x))
    };
    expect(refusal(() => applyFiling(unproved, without, { label: LABEL, account: ACCOUNT, chain: gone }))).toBe(
      'applied'
    );
    /* The control: a statement carried by such a seat's retirement is still held to a wallet its entry proved, and there is none. */
    expect(
      refusal(() =>
        applyFiling(unproved, retireFiling(three, retireBo), { label: LABEL, account: ACCOUNT, chain: gone })
      )
    ).toBe('statement-not-the-leavers');
    /* RED WHEN: a statement for another seat is carried by a retirement, on a device or at the service. */
    const forCy = retireFiling(three, { ...retireBo, statement: CY.records });
    expect(refusal(() => applyFiling(three, forCy, { label: LABEL, account: ACCOUNT, chain: gone }))).toBe(
      'statement-not-the-leavers'
    );
    expect(refusal(() => atTheServer(three, forCy, { label: LABEL, account: ACCOUNT, chain: gone }))).toBe(
      'statement-not-the-leavers'
    );
    /* Ada's wallet signs a statement for Bo's seat, naming Bo's records key. */
    const notBos = retireFiling(three, {
      ...retireBo,
      statement: signRecordsKey(
        identityFromSecret(new Uint8Array(32).fill(1)),
        LABEL,
        ACCOUNT,
        new Uint8Array(32).fill(102),
        BO.seat
      )
    });
    /* RED WHEN: a statement not signed by the leaving seat's own wallet is believed on a device. */
    expect(refusal(() => applyFiling(three, notBos, { label: LABEL, account: ACCOUNT, chain: gone }))).toBe(
      'statement-not-the-leavers'
    );
    /* The service holds no seat's wallet key and checks the shape alone; a device judges whose wallet signed it. */
    expect(refusal(() => atTheServer(three, notBos, { label: LABEL, account: ACCOUNT, chain: gone }))).toBe('applied');
    /* RED WHEN: the leaver's own statement is not kept with its retirement. */
    expect(boRetired.seats.find((x) => x.seat === BO.seat)!.retiredStatement).toEqual(BO.records);
  });

  it("THE STATEMENT A RETIREMENT CARRIES IS TAKEN FROM THE ROSTER AS THE LEAVER'S OWN WALLET SIGNED IT", () => {
    const bo = three.seats.find((x) => x.seat === BO.seat)!;
    const taken = leaversStatementIn(attested(ADA, BO, CY), bo, LABEL, ACCOUNT);
    /* RED WHEN: the statement taken is not the one the leaver's own wallet signed for its seat. */
    expect(taken).toEqual(BO.records);
    expect(
      applyFiling(three, retireFiling(three, { ...retireBo, statement: taken! }), {
        label: LABEL,
        account: ACCOUNT,
        chain: gone
      }).seats.find((x) => x.seat === BO.seat)!.retiredStatement
    ).toEqual(BO.records);
    /* RED WHEN: a statement another wallet signed for the seat, or one naming another records key, is taken for the retirement. */
    const notBos = signRecordsKey(
      identityFromSecret(new Uint8Array(32).fill(1)),
      LABEL,
      ACCOUNT,
      new Uint8Array(32).fill(102),
      BO.seat
    );
    expect(
      leaversStatementIn(
        [...attested(ADA, CY), { committeeKey: BO.committeeKey, statement: notBos }],
        bo,
        LABEL,
        ACCOUNT
      )
    ).toBeNull();
    const otherKey = signRecordsKey(
      identityFromSecret(new Uint8Array(32).fill(2)),
      LABEL,
      ACCOUNT,
      new Uint8Array(32).fill(55),
      BO.seat
    );
    expect(
      leaversStatementIn(
        [...attested(ADA, BO, CY), { committeeKey: BO.committeeKey, statement: otherKey }],
        bo,
        LABEL,
        ACCOUNT
      )
    ).toBeNull();
    /* RED WHEN: a seat already retired is given a statement for a second retirement. */
    expect(
      leaversStatementIn(
        attested(ADA, BO, CY),
        boRetired.seats.find((x) => x.seat === BO.seat)!,
        LABEL,
        ACCOUNT
      )
    ).toBeNull();
  });
});
