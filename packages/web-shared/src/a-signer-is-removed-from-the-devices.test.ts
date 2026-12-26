/** A signer is removed from each signer's own device: the raise, the approvals, the retirement, and the carrying out. */

import { type Hex } from 'vaults-core/core/crypto.js';
import type { RetirementTerms } from 'vaults-core/core/proposal-filing.js';
import { messageOf, nameOf } from 'vaults-core/core/what-was-thrown.js';
import { NO_RETIREMENT } from 'vaults-core/midnight/retirement-digest.js';
import { describe, expect, it, vi } from 'vitest';

import {
  aCompany,
  ADA,
  BO,
  CY,
  DEE,
  digestOf,
  KEY,
  opensTheRound,
  POLICY,
  seams,
  seatOf,
  STATEMENT
} from './a-signer-is-removed-from-the-devices.test-support.js';
import { governOnDevice } from './company-change-on-device.js';
import { RAISE_NOT_CHECKED } from './record-refused-here.js';
import { filerRefusedHere } from './roster-here.js';
import { leavingBoundariesHere, refuseWhatALeaverFiledHere, seatsLeavingHere } from './seats-leaving-here.js';
import { RemovalRaisedAgain, removeSignerOnDevice } from './signer-removed-on-device.js';
import { type PolicyGovernanceDoors, setPolicyBarOnDevice } from './spending-policy-here.js';
import { judgeIn } from './vault-page-doors.js';

vi.mock('./spending-policy-read-here.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  bandsInForceHere: async () => seams.bands
}));
vi.mock('./round-opened-here.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  openTheRoundHere: (...a: unknown[]) => opensTheRound(a)
}));
/* The account's asset blinding a raise commits with, from the state its founding seat signed: not this file's subject. */
vi.mock('./run-rebuilt-here.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assetBlindingHere: async () => '55'.repeat(32)
}));
/* Every proposal the service lists is one the company's records name: a withheld proposal is `listedHere`'s own subject. */
vi.mock('./vault-page-doors.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listedHere: (_h: unknown, _s: unknown, served: unknown) => served
}));

describe("A SIGNER REMOVED, FROM EACH SIGNER'S OWN DEVICE", () => {
  it('ONE PRESS EACH: THE RAISE AND EACH APPROVAL; THE CHAIN TAKES THE LEAF OFF FIRST, THEN THE RETIREMENT IS FILED AND THE DIRECTORY ANCHORED', async () => {
    const co = aCompany({ waiting: true });
    expect((await co.deviceOf(ADA).remove(BO)).state).toBe('waiting-for-approvals');
    const out = await co.deviceOf(CY).remove(BO);
    expect(out.state).toBe('done');
    /* RED WHEN: the retirement is filed before the chain takes the leaf off, or the directory is not anchored after it. */
    expect(co.log).toEqual([
      'raise remove bo',
      'approve by cy',
      'carry removeSignerAndSetThreshold removing',
      'file retirement 4',
      'anchor the records'
    ]);
    /* RED WHEN: the leaf the chain holds is left, or the directory does not hold the seat retired at its boundary. */
    expect(co.chain.has(BO.seat)).toBe(false);
    expect(co.dir.seats.find((x) => x.seat === BO.seat)!.retired).toBe(true);
  });

  it('A REMOVAL WITH A NEW THRESHOLD SEALS IT AT THE RAISE AND IS CARRIED OUT WITH IT, AND ITS OWN APPROVAL AND RETIREMENT HOLD ITS RISE UP NO MORE THAN ANY REMOVAL', async () => {
    const co = aCompany({ seated: [ADA, BO, CY, DEE], bar: 2 });
    expect((await co.deviceOf(ADA).remove(BO, 3)).state).toBe('waiting-for-approvals');
    /* RED WHEN: the threshold is dropped from what the raise seals, so the approvers are shown and carry out a removal that keeps the old one. */
    expect(co.log[0]).toBe('raise remove bo needing 3');
    const raised = [...co.rounds.values()][0]!.opened;
    expect(raised.governance).toEqual({
      kind: 'remove-signer',
      leaf: BO.seat,
      threshold: '3',
      retirement: digestOf(BO.seat, raised.retirement)
    });
    /* RED WHEN: the threshold above the seat bar is refused because of this removal's own approval. */
    expect((await co.deviceOf(CY).remove(BO, 3)).state).toBe('done');
    /* RED WHEN: the removal is carried out keeping the threshold in force. */
    expect(co.log).toContain('carry removeSignerAndSetThreshold removing needing 3');
    expect(co.chain.has(BO.seat)).toBe(false);
  });

  it("A REMOVAL WITH A NEW THRESHOLD IS NOT APPROVED AS ONE WITH ANOTHER, AND A RISE ABOVE THE SEAT BAR WAITS FOR ANOTHER SIGNER'S APPROVED REMOVAL", async () => {
    const co = aCompany({ seated: [ADA, BO, CY, DEE], bar: 2 });
    await co.deviceOf(ADA).remove(BO, 3);
    /* RED WHEN: an approval for a removal at another threshold is counted for this one. */
    await expect(
      removeSignerOnDevice(co.deviceOf(CY).doors, {
        viewingKey: KEY,
        leaf: BO.seat,
        name: 'bo',
        newThreshold: 2,
        approveOnly: [...co.rounds.values()][0]!.chainId
      })
    ).rejects.toThrow();
    co.approvedOnTheChain();
    /* RED WHEN: another removal raising the threshold above the seat bar goes ahead while Bo's removal is approved and not yet carried out. */
    await expect(co.deviceOf(ADA).remove(DEE, 3)).rejects.toThrow(/while a removal of a signer is approved/u);
    /* RED WHEN: a part of an approval is taken as a threshold. */
    await expect(co.deviceOf(ADA).remove(DEE, 1.5)).rejects.toThrow(/whole number/u);
  });

  it("TWO OPEN REMOVALS OF ONE SEAT AT DIFFERENT THRESHOLDS: EACH IS CARRIED OUT UNDER ITS OWN PROPOSAL, NEVER THE OTHER'S", async () => {
    const co = aCompany({ seated: [ADA, BO, CY, DEE], bar: 2 });
    await co.deviceOf(ADA).remove(BO);
    await co.deviceOf(ADA).remove(BO, 3);
    const [keeps, needing3] = [...co.rounds.values()];
    expect(needing3!.opened.governance).toEqual({
      kind: 'remove-signer',
      leaf: BO.seat,
      threshold: '3',
      retirement: digestOf(BO.seat, needing3!.opened.retirement)
    });
    /* RED WHEN: the removal at 3 is approved and carried out under the proposal of the one keeping the threshold. */
    expect((await co.deviceOf(CY).remove(BO, 3)).state).toBe('done');
    expect(co.log).toContain('carry removeSignerAndSetThreshold removing needing 3');
    expect([co.rounds.get(keeps!.id)!.status, co.rounds.get(needing3!.id)!.status]).toEqual(['open', 'executed']);
  });

  it("THE LEAVING SEAT'S OWN APPROVAL COUNTS, AND A REMOVAL SHORT OF THE SEAT BAR IS NOT CARRIED OUT", async () => {
    const co = aCompany({ bar: 2 });
    await co.deviceOf(BO).remove(BO);
    /* RED WHEN: a removal is carried out at the account's threshold of one, below the seat bar of two. */
    expect(co.log).toEqual(['raise remove bo']);
    expect(co.chain.has(BO.seat)).toBe(true);
    /* RED WHEN: the leaving seat's own approval is not counted toward its removal, or its own raise of it is refused as a proposal a leaver filed. */
    expect((await co.deviceOf(ADA).remove(BO)).state).toBe('done');
    expect(co.chain.has(BO.seat)).toBe(false);
  });

  it('A REMOVAL WITHDRAWN ON THE CHAIN AT ITS BAR IS NOT CARRIED OUT, AND NO RETIREMENT IS FILED FOR IT', async () => {
    const co = aCompany({ bar: 2 });
    expect((await co.deviceOf(ADA).remove(BO)).state).toBe('waiting-for-approvals');
    const round = [...co.rounds.values()][0]!;
    /*
     * While cy's device works, cy's approval sent earlier lands, bringing it to its bar, and its raiser withdraws it:
     * the chain reads it closed at 2 of 2 and keeps cy's approval marker.
     */
    co.meanwhile(() => {
      co.approvalLands(round.id, CY);
      co.withdrawnOnTheChain(round.chainId);
    });
    co.log.length = 0;
    /* RED WHEN: a closed proposal's count at close is read as a count it can still be carried out at - the retirement is filed and the carrying out refused. */
    await expect(co.deviceOf(CY).remove(BO)).rejects.toThrow(/may have been withdrawn/u);
    expect(co.log.filter((l) => l.startsWith('file ') || l.startsWith('carry'))).toEqual([]);
    expect(co.dir.seats.find((x) => x.seat === BO.seat)!.retired ?? null).toBeNull();
    expect(co.chain.has(BO.seat)).toBe(true);
  });

  it('A REMOVAL WHOSE PROPOSAL IS CLOSED WHILE THE ACCOUNT STILL HOLDS THE SEAT IS NEVER SAID AS DONE, AND IS FINISHED ONCE THE SEAT IS GONE', async () => {
    const co = aCompany();
    expect((await co.deviceOf(ADA).remove(BO)).state).toBe('waiting-for-approvals');
    co.seatStays(true);
    const e: unknown = await co
      .deviceOf(CY)
      .remove(BO)
      .catch((x: unknown) => x);
    /* RED WHEN: a signer is said to be gone because their removal's proposal closed, though the account still holds their seat. */
    expect(nameOf(e)).toBe('SeatStillHeld');
    /* RED WHEN: a removal the chain took is said as not sent, so it is sent again. */
    expect(e).toMatchObject({ nothingWasSent: false });
    /* RED WHEN: a seat the account still holds is retired in the directory. */
    expect(co.log.filter((l) => l.startsWith('file '))).toEqual([]);
    co.chain.delete(BO.seat);
    expect((await co.deviceOf(CY).remove(BO)).state).toBe('done');
    expect(co.dir.seats.find((x) => x.seat === BO.seat)!.retired).toBe(true);
  });

  it('A SECOND REMOVAL IS REFUSED WHILE ONE IS IN FLIGHT: A SEAT THE CHAIN REMOVED WHOSE RETIREMENT THE DIRECTORY DOES NOT HOLD YET', async () => {
    const co = aCompany({ seated: [ADA, BO, CY, DEE] });
    co.removalCarried(CY.seat, 'c7'.repeat(32));
    /* RED WHEN: a second removal is raised while the chain recorded another seat's retirement the directory does not hold. */
    await expect(co.deviceOf(ADA).remove(BO)).rejects.toThrow(/another signer's removal is not finished/u);
    expect(co.log).toEqual([]);
  });

  it('A SEAT OFF THE CHAIN WHOSE REMOVAL THE CHAIN NEVER RECORDED HOLDS NO OTHER REMOVAL UP', async () => {
    const co = aCompany({ seated: [ADA, BO, CY, DEE] });
    co.chain.delete(CY.seat);
    /* RED WHEN: a seat off the chain is taken for a removal in flight though the chain recorded no removal of it. */
    expect((await co.deviceOf(ADA).remove(BO)).state).toBe('waiting-for-approvals');
  });

  it('A SEAT THE CHAIN REMOVED WITH NO RETIREMENT IS RETIRED EMPTY BY A STAYING DEVICE THAT FINISHES ITS REMOVAL, AND HOLDS ANOTHER REMOVAL UP UNTIL THEN', async () => {
    const co = aCompany({ seated: [ADA, BO, CY, DEE] });
    co.removalCarried(CY.seat, NO_RETIREMENT);
    /* RED WHEN: a seat the chain removed with no retirement is not taken for a removal in flight, so nothing files its retirement. */
    await expect(co.deviceOf(ADA).remove(BO)).rejects.toThrow(/another signer's removal is not finished/u);
    expect(co.log).toEqual([]);
    /* RED WHEN: a staying device finds no retirement to file for a seat the chain removed with none recorded. */
    expect((await co.deviceOf(ADA).remove(CY)).state).toBe('done');
    const cy = co.dir.seats.find((x) => x.seat === CY.seat)!;
    /* RED WHEN: the retirement filed under no recorded retirement keeps a boundary or a statement of the seat. */
    expect([cy.retired, cy.retiredStatement]).toEqual([true, undefined]);
    expect((await co.deviceOf(ADA).remove(BO)).state).toBe('waiting-for-approvals');
  });

  it('A REMOVAL THAT WOULD LEAVE NO ADMIN IS NOT RAISED, AND SAYS TO INVITE ANOTHER ADMIN FIRST', async () => {
    const co = aCompany();
    co.dir = {
      ...co.dir,
      seats: co.dir.seats.map((x) => (x.seat === ADA.seat ? x : { ...x, role: 'approver' as const }))
    };
    /* RED WHEN: the last admin's seat is removed while only seats that may not admit a new signer stay. */
    await expect(co.deviceOf(BO).remove(ADA)).rejects.toThrow(
      /nobody left is an admin in the company's records.*Invite another admin first/u
    );
    expect(co.log).toEqual([]);
    /* RED WHEN: an admin the roster has not admitted counts as staying, though only an admitted admin can admit anybody. */
    co.dir = { ...co.dir, seats: co.dir.seats.map((x) => (x.seat === CY.seat ? { ...x, role: 'admin' as const } : x)) };
    co.notAdmitted(CY);
    await expect(co.deviceOf(BO).remove(ADA)).rejects.toThrow(/nobody left is an admin in the company's records/u);
    expect(co.log).toEqual([]);
    /* With another admitted admin staying, the same removal is raised. */
    const admitted = aCompany();
    admitted.dir = {
      ...admitted.dir,
      seats: admitted.dir.seats.map((x) => (x.seat === BO.seat ? { ...x, role: 'approver' as const } : x))
    };
    await admitted.deviceOf(BO).remove(ADA);
    expect(admitted.log).not.toEqual([]);
  });

  it("AN APPROVER WHOSE ROSTER HOLDS THE LEAVER'S STATEMENT REFUSES A RETIREMENT THAT LEAVES IT OUT OR CHANGES IT", async () => {
    const co = aCompany();
    /* Ada's device holds no statement for Bo, so her raise carries none. */
    await co.deviceOf(ADA).remove(BO);
    /* RED WHEN: a device whose roster holds the leaver's statement approves a retirement without it. */
    await expect(co.deviceOf(CY, { statement: STATEMENT }).remove(BO)).rejects.toThrow(/records-key statement/u);
    await expect(
      co.deviceOf(CY, { statement: { ...STATEMENT, signature: '8c'.repeat(64) } }).remove(BO)
    ).rejects.toThrow(/records-key statement/u);
    expect(co.log).toEqual(['raise remove bo']);
    /* The control: raised with the statement, the same device approves it (four seats, so three stay for a bar of three). */
    const again = aCompany({ seated: [ADA, BO, CY, DEE], bar: 3 });
    await again.deviceOf(ADA, { statement: STATEMENT }).remove(BO);
    expect((await again.deviceOf(CY, { statement: STATEMENT }).remove(BO)).state).toBe('waiting-for-approvals');
    expect(again.log).toContain('approve by cy');
  });

  it('THE BOUNDARY AT THE RAISE IS FINAL: THE LEAVER FILING BEFORE EACH APPROVAL AND BEFORE THE CARRYING OUT VOIDS NOTHING; WHAT THEY FILE BEFORE THE APPROVAL IS ANCHORED, AND NOTHING FROM THE APPROVAL ON; NONE OF IT IS BELIEVED ONCE THEY LEAVE', async () => {
    const co = aCompany({ seated: [ADA, BO, CY, DEE], bar: 3 });
    const cy = co.deviceOf(CY);
    /* What Bo files is anchored by a staying device on its way in, as every device that may anchor does. */
    const leaverFiles = async (version: number) => {
      co.leaverFilesAgain(version);
      await cy.doors.anchorDirectory!();
    };
    await co.deviceOf(ADA).remove(BO);
    await leaverFiles(2);
    /* RED WHEN: a version the leaver filed after the raise voids the next approval, so the leaver can hold their own removal off. */
    expect((await cy.remove(BO)).state).toBe('waiting-for-approvals');
    await leaverFiles(3);
    /* Dee's approval lands, bringing the removal to its bar; nobody has carried it out yet. */
    co.approvalLands([...co.rounds.values()][0]!.id, DEE);
    await leaverFiles(4);
    /* RED WHEN: a version the leaver filed between the last approval and the carrying out stops the carrying out. */
    expect((await co.deviceOf(ADA).remove(BO)).state).toBe('done');
    expect(co.chain.has(BO.seat)).toBe(false);
    expect(co.dir.seats.find((x) => x.seat === BO.seat)!.retired).toBe(true);
    /* RED WHEN: a staying device anchors a version a seat under a raised removal filed past the boundary the raise signed. */
    /* RED WHEN: a removal waiting for its approvals stops a staying device anchoring what the leaver files, or an approved one does not. */
    expect(co.history.get(POLICY)!.map((v) => v.version)).toEqual([1, 2, 3]);
    expect(co.pending.map((e) => e.version)).toEqual([4]);
    /* RED WHEN: a press after the raise asks its page to anchor what the leaver filed, where that page's anchor is not told the removal is raised. */
    expect(co.log.filter((x) => x === 'anchor the records')).toHaveLength(4);
    /* RED WHEN: a version the leaver filed after the raise is believed by a device once they are retired. */
    const judge = judgeIn(co.here());
    for (const version of [2, 3, 4]) {
      expect(
        judge(BO.signing.publicKey, 'spending-policy', 'spending-policy:pol_1', {
          store: 'company',
          kind: 'spending-policy',
          id: 'pol_1',
          version,
          digest: version.toString(16).padStart(2, '0').repeat(32) as Hex
        })
      ).toEqual(expect.stringMatching(/later than the last version that seat filed before it left/u));
    }
    /* The control: the version the boundary keeps is believed. */
    expect(
      judge(BO.signing.publicKey, 'spending-policy', 'spending-policy:pol_1', {
        store: 'company',
        kind: 'spending-policy',
        id: 'pol_1',
        version: 1,
        digest: '01'.repeat(32) as Hex
      })
    ).toBeNull();
  });

  it("A VERSION THE LEAVER'S OWN DEVICE ANCHORS AFTER THE RAISE IS NOT BELIEVED ONCE THE REMOVAL IS APPROVED, AND VOIDS NO APPROVAL", async () => {
    const co = aCompany();
    co.leaverFilesPool(6);
    /* The raise anchors the leaver's pool version 6 first, so its boundary keeps it. */
    await co.deviceOf(ADA).remove(BO);
    co.approvedOnTheChain();
    co.leaverFilesPool(7);
    co.anchorsWhatIsFiled();
    const cy = co.deviceOf(CY);
    const leaving = (await leavingBoundariesHere(cy.doors, KEY)).boundaries;
    const here = co.here();
    const read = {
      store: 'vault' as const,
      kind: 'pool' as const,
      id: 'ff'.repeat(32),
      version: 7,
      digest: '03'.repeat(32) as Hex
    };
    /* RED WHEN: a device that knows the removal is approved believes a version the leaver filed past the boundary the raise signed. */
    expect(
      judgeIn({ ...here, records: { ...here.records, leaving } })(
        BO.signing.publicKey,
        'pool',
        `vault:${'ff'.repeat(32)}:pool`,
        read
      )
    ).toEqual(expect.stringMatching(/later than the last version that seat filed before it left/u));
    /* RED WHEN: a pool or journal version the leaver anchored after the raise voids an approval. */
    expect((await cy.remove(BO)).state).toBe('done');
    expect(co.dir.seats.find((x) => x.seat === BO.seat)!.retired).toBe(true);
    /* RED WHEN: once the leaver is retired, a device that reads no removal believes the version they anchored after the raise. */
    expect(judgeIn(co.here())(BO.signing.publicKey, 'pool', `vault:${'ff'.repeat(32)}:pool`, read)).toEqual(
      expect.stringMatching(/later than the last version that seat filed before it left/u)
    );
    /* The control: the version the boundary keeps is believed. */
    expect(
      judgeIn(co.here())(BO.signing.publicKey, 'pool', `vault:${'ff'.repeat(32)}:pool`, { ...read, version: 6 })
    ).toBeNull();
    /* RED WHEN: the version the boundary keeps is refused as the record's newest because of a version above it no device believes. */
    expect(
      judgeIn(co.here())(BO.signing.publicKey, 'pool', `vault:${'ff'.repeat(32)}:pool`, { ...read, version: 6 }, true)
    ).toBeNull();
    expect(judgeIn(co.here()).pastItsBoundary!(BO.signing.publicKey, `vault:${'ff'.repeat(32)}:pool`, 7)).toBe(true);
    /* The control: a seat whose boundary is not final has no version passed over. */
    expect(judgeIn(co.here()).pastItsBoundary!(CY.signing.publicKey, `vault:${'ff'.repeat(32)}:pool`, 7)).toBe(false);
  });

  it('A VERSION THE LEAVER HAD ANCHORED AT THE RAISE IS KEPT: THE BOUNDARY IS WORKED OUT AT THE RAISE, NEVER WRITTEN BY THE RAISER', async () => {
    const co = aCompany();
    co.leaverFilesPool(6);
    await co.deviceOf(ADA).remove(BO);
    expect((await co.deviceOf(CY).remove(BO)).state).toBe('done');
    const pool = `vault:${'ff'.repeat(32)}:pool`;
    const kept = co.history.get(`vault:pool:${'ff'.repeat(32)}`)!.find((v) => v.version === 6)!;
    const read = {
      store: 'vault' as const,
      kind: 'pool' as const,
      id: 'ff'.repeat(32),
      version: 6,
      digest: kept.digest
    };
    /* RED WHEN: a version anchored by the head at the raise is left out of the retired seat's boundary, so it is never read again. */
    expect(judgeIn(co.here())(kept.filedBy as Hex, 'pool', pool, read)).toBeNull();
  });

  it('THE ROSTER IS JUDGED AS EVERY RECORD: A VERSION THE LEAVER HAD ANCHORED AT THE RAISE STANDS FOR ITS FILER, AND ONE IT NEVER ANCHORED DOES NOT', async () => {
    const co = aCompany();
    co.leaverFilesRoster(3);
    await co.deviceOf(ADA).remove(BO);
    expect((await co.deviceOf(CY).remove(BO)).state).toBe('done');
    /* RED WHEN: a retired seat's anchored roster version inside its boundary is refused for its filer, so an older one is read. */
    expect(filerRefusedHere(co.here(), BO.signing.publicKey, 3)).toBe(false);
    /* RED WHEN: a version the retired seat never anchored is believed because it falls inside the boundary. */
    expect(filerRefusedHere(co.here(), BO.signing.publicKey, 2)).toBe(true);
  });

  it("WHAT IS ANCHORED IN THE RAISE'S OWN BLOCK, BY THE LEAVER OR ANY OTHER SEAT, IS INSIDE THE BOUNDARY AND SENDS NOTHING BACK", async () => {
    const co = aCompany();
    /* A policy version Bo filed is anchored while Ada's raise is proved and sent: it lands in the raise's block. */
    co.whileTheRaiseIsSent(() => {
      co.leaverFilesAgain(2);
      co.anchorsWhatIsFiled();
    });
    /* RED WHEN: an anchor between the raiser's read and the raise's landing sends the removal back, so it is never approved. */
    expect((await co.deviceOf(ADA).remove(BO)).state).toBe('waiting-for-approvals');
    expect((await co.deviceOf(CY).remove(BO)).state).toBe('done');
    expect(co.dir.seats.find((x) => x.seat === BO.seat)!.retired).toBe(true);
    const read = {
      store: 'company' as const,
      kind: 'spending-policy',
      id: 'pol_1',
      version: 2,
      digest: '02'.repeat(32) as Hex
    };
    /* RED WHEN: the boundary is worked out at the head the raise passed, not at the end of its block. */
    expect(judgeIn(co.here())(BO.signing.publicKey, 'spending-policy', 'spending-policy:pol_1', read)).toBeNull();
  });

  it("AN ANCHOR LANDING AFTER THE RAISE, THE APPROVER'S OWN INCLUDED, NEVER SENDS IT BACK", async () => {
    const co = aCompany({ seated: [ADA, BO, CY, DEE], bar: 3 });
    await co.deviceOf(ADA).remove(BO);
    co.leaverFilesAgain(2);
    co.anchorsWhatIsFiled();
    /* RED WHEN: a head anchored after the raise landed refuses the approval, so anyone who anchors holds the removal off. */
    expect((await co.deviceOf(CY).remove(BO)).state).toBe('waiting-for-approvals');
    co.leaverFilesAgain(3);
    await co.deviceOf(DEE).doors.anchorDirectory!();
    expect((await co.deviceOf(DEE).remove(BO)).state).toBe('done');
  });

  it('A REMOVAL RAISED OVER A HEAD THIS DEVICE HAS NOT CHECKED IS APPROVED HERE: ONLY THE SEAT BAR AT ITS RAISE IS JUDGED', async () => {
    const co = aCompany();
    await co.deviceOf(ADA).remove(BO);
    const round = [...co.rounds.values()][0]!;
    round.atRaise = { ...round.atRaise, head: 'ab'.repeat(32) };
    /* RED WHEN: an approval is refused for a raise head this device has not checked, though approving judges no boundary. */
    expect((await co.deviceOf(CY).remove(BO)).state).toBe('done');
    expect(co.chain.has(BO.seat)).toBe(false);
  });

  it("A REMOVAL IS RAISED WHILE THE LEAVER'S POLICY VERSION WAITS UNANCHORED ON A DEVICE THAT ANCHORS NOTHING, AND THAT VERSION IS NEVER BELIEVED", async () => {
    const co = aCompany();
    co.leaverFilesAgain(2);
    /* RED WHEN: a raise is refused while the leaver has filings not yet anchored. */
    expect((await co.deviceOf(ADA, { anchors: false }).remove(BO)).state).toBe('waiting-for-approvals');
    expect((await co.deviceOf(CY).remove(BO)).state).toBe('done');
    const judged = (version: number) =>
      judgeIn(co.here())(BO.signing.publicKey, 'spending-policy', 'spending-policy:pol_1', {
        store: 'company',
        kind: 'spending-policy',
        id: 'pol_1',
        version,
        digest: version.toString(16).padStart(2, '0').repeat(32) as Hex
      });
    /* RED WHEN: once the leaver is retired, a version they filed and never anchored is believed, or the one anchored at the raise is not. */
    expect([judged(1), judged(2)]).toEqual([
      null,
      expect.stringMatching(/later than the last version that seat filed/u)
    ]);
  });

  it('A RETIREMENT BELOW THE SEAT BAR THE ACCOUNT HELD AT ITS RAISE IS NOT APPROVED, IN WORDS THAT NEVER SAY WITHDRAW', async () => {
    const co = aCompany();
    await co.deviceOf(ADA).remove(BO);
    const round = [...co.rounds.values()][0]!;
    round.atRaise = { ...round.atRaise, seatBar: round.opened.retirement!.threshold + 1 };
    const refused = await co
      .deviceOf(CY)
      .remove(BO)
      .catch((e: unknown) => (e instanceof Error ? e.message : ''));
    /* RED WHEN: a retirement is approved below the bar at its raise, or judged against the bar now. */
    expect(refused).toMatch(/needed on the company's account when it was raised/u);
    /* RED WHEN: a removal that cannot be withdrawn once carried is told to be withdrawn. */
    expect(refused).not.toMatch(/withdraw/iu);
    expect(co.chain.has(BO.seat)).toBe(true);
  });

  it('A RAISER WRITES NO BOUNDARY: ONE SEALED BESIDE THE TERMS IS NEVER READ, AND THE RETIRED SEAT KEEPS ONLY WHAT IT FILED BY THE RAISE', async () => {
    const co = aCompany();
    await co.deviceOf(ADA).remove(BO);
    const round = [...co.rounds.values()][0]!;
    const pool = `vault:${'ff'.repeat(32)}:pool`;
    /* A field outside the terms, as a raiser could seal it, is the case under test. */
    round.opened = {
      ...round.opened,
      retirement: { ...round.opened.retirement!, filedUpTo: { [pool]: 999 } } as RetirementTerms
    };
    expect((await co.deviceOf(CY).remove(BO)).state).toBe('done');
    const read = {
      store: 'vault' as const,
      kind: 'pool' as const,
      id: 'ff'.repeat(32),
      version: 999,
      digest: '02'.repeat(32) as Hex
    };
    /* RED WHEN: a boundary a raiser sealed is believed, so a retired seat keeps filing up to a number someone wrote. */
    expect(judgeIn(co.here())(BO.signing.publicKey, 'pool', pool, read)).toEqual(
      expect.stringMatching(/later than the last version that seat filed before it left/u)
    );
  });

  it('A REMOVAL IS CARRIED WITH NO SIGNATURE OF ITS RETIREMENT, AND ITS RETIREMENT IS BELIEVED FROM THE CHAIN ALONE', async () => {
    const co = aCompany();
    await co.deviceOf(ADA).remove(BO);
    /* RED WHEN: the removal waits on signatures of its retirement, or files it before the chain carries the removal. */
    expect((await co.deviceOf(CY).remove(BO)).state).toBe('done');
    expect(co.log.filter((x) => x.startsWith('carry') || x.startsWith('file'))).toEqual([
      'carry removeSignerAndSetThreshold removing',
      'file retirement 4'
    ]);
    /* RED WHEN: the retirement filed is not the one whose digest the carried removal recorded, so no device believes it. */
    expect(co.dir.seats.find((x) => x.seat === BO.seat)!.retired).not.toBeNull();
    expect(co.chain.has(BO.seat)).toBe(false);
  });

  it('ANOTHER CHANGE FILED TO THE DIRECTORY BEFORE THE REMOVAL IS CARRIED VOIDS NOTHING: THE RETIREMENT IS FILED AS THE VERSION AFTER IT', async () => {
    const co = aCompany();
    await co.deviceOf(ADA).remove(BO);
    co.anotherVersion();
    /* RED WHEN: a change to the directory filed meanwhile holds the removal up, or the retirement is filed at a version taken. */
    expect((await co.deviceOf(CY).remove(BO)).state).toBe('done');
    expect(co.log).toContain('file retirement 5');
    expect(co.log.filter((x) => x.startsWith('approve by ada'))).toHaveLength(0);
  });

  it('BEFORE ITS RETIREMENT IS FILED, A SEAT THE CHAIN REMOVED IS JUDGED BY ITS BOUNDARY AT THE RAISE: ITS ROSTER INSIDE IT STANDS, ITS POOL PAST IT IS PASSED OVER', async () => {
    const co = aCompany();
    co.leaverFilesRoster(3);
    await co.deviceOf(ADA).remove(BO);
    co.leaverFilesPool(7);
    co.anchorsWhatIsFiled();
    await expect(co.deviceOf(CY, { files: false }).remove(BO)).rejects.toThrow(/cannot file a retirement/u);
    expect(co.dir.seats.find((x) => x.seat === BO.seat)!.retired).toBeNull();
    /* RED WHEN: a removed seat's anchored roster version inside its boundary is refused for its filer until it is retired. */
    expect(filerRefusedHere(co.here(), BO.signing.publicKey, 3)).toBe(false);
    /* RED WHEN: a pool version the removed seat anchored after the raise is believed until its retirement is filed. */
    expect(judgeIn(co.here()).pastItsBoundary!(BO.signing.publicKey, `vault:${'ff'.repeat(32)}:pool`, 7)).toBe(true);
  });

  it('A REMOVAL THE CHAIN CARRIED WHOSE RETIREMENT WAS NOT FILED IS FINISHED FROM ANOTHER STAYING DEVICE, NOTHING SIGNED AND NOTHING RAISED AGAIN', async () => {
    const co = aCompany();
    await co.deviceOf(ADA).remove(BO);
    /* Cy approves and carries the removal out; her page cannot file the retirement. */
    await expect(co.deviceOf(CY, { files: false }).remove(BO)).rejects.toThrow(/cannot file a retirement/u);
    expect(co.chain.has(BO.seat)).toBe(false);
    expect(co.dir.seats.find((x) => x.seat === BO.seat)!.retired).toBeNull();
    /* RED WHEN: a staying device that opened the removal does not file its retirement once the chain has taken the leaf off. */
    expect((await co.deviceOf(ADA).remove(BO)).state).toBe('done');
    expect(co.dir.seats.find((x) => x.seat === BO.seat)!.retired).not.toBeNull();
    expect(co.log.filter((x) => x.startsWith('raise'))).toEqual(['raise remove bo']);
  });

  it('a removal is filed under the name its caller gives, and under its own when none is given', async () => {
    const co = aCompany();
    await removeSignerOnDevice(co.deviceOf(ADA).doors, {
      viewingKey: KEY,
      leaf: BO.seat,
      name: 'bo',
      summary: "Change bo's role to approver"
    });
    /* RED WHEN: the name a change of role gives its removal is not the one sealed in the proposal its approvers open. */
    expect([...co.rounds.values()].map((r) => r.opened.summary)).toEqual(["Change bo's role to approver"]);
    const plain = aCompany();
    await plain.deviceOf(ADA).remove(BO);
    expect([...plain.rounds.values()].map((r) => r.opened.summary)).toEqual(['Remove bo as a signer']);
  });

  it('a seat the chain no longer holds, with no retirement any device can file, is refused under a name of its own', async () => {
    const co = aCompany();
    co.chain.delete(BO.seat);
    const refused = await co
      .deviceOf(ADA)
      .remove(BO)
      .then(
        () => null,
        (e: unknown) => e
      );
    /* RED WHEN: the refusal that only a device holding the retirement can clear reaches the page as an unnamed error. */
    expect(nameOf(refused)).toBe('NoRetirementToFile');
    expect(messageOf(refused)).toMatch(/finds no retirement of their seat that the chain recorded/u);
  });

  it('A REMOVAL RAISED BEFORE ANOTHER SIGNER WAS REMOVED IS NEVER APPROVED OR CARRIED, AND NOTHING IS FILED', async () => {
    const co = aCompany({ seated: [ADA, BO, CY, DEE] });
    await co.deviceOf(ADA).remove(BO);
    co.anotherRemovalCarried();
    /* RED WHEN: a device approves, or files the retirement for, a removal the chain will refuse because a signer left since. */
    const refused = await co
      .deviceOf(CY)
      .remove(BO)
      .catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(RemovalRaisedAgain);
    expect(messageOf(refused)).toMatch(/raise the removal again/u);
    expect(co.log).toEqual(['raise remove bo']);
    expect(co.dir.seats.find((x) => x.seat === BO.seat)!.retired).toBeNull();
  });

  it("A CARRYING OUT THAT LOSES TO ANOTHER DEVICE'S IS READ BACK FROM THE CHAIN AS DONE", async () => {
    const co = aCompany();
    await co.deviceOf(ADA).remove(BO);
    const cy = co.deviceOf(CY);
    /* Another device carries the removal out while Cy's is building its call. */
    const build = cy.doors.builder.governedCall;
    (cy.doors.builder as { governedCall: typeof build }).governedCall = async (a) => {
      if (a.order.circuit === 'removeSignerAndSetThreshold') {
        co.removalCarried(BO.seat, a.order.retirement);
        const [id, round] = [...co.rounds.entries()][0]!;
        co.rounds.set(id, { ...round, status: 'executed' });
      }
      return build(a);
    };
    /* RED WHEN: a removal the chain carried out is answered as a failure because another device carried it first. */
    expect((await cy.remove(BO)).state).toBe('done');
  });

  it('A CARRYING OUT THAT FAILS IS SENT AGAIN BY ANOTHER DEVICE, AND THE RETIREMENT IS FILED ONCE, AFTER IT LANDS', async () => {
    const co = aCompany();
    await co.deviceOf(ADA).remove(BO);
    co.failsOnce();
    await expect(co.deviceOf(CY).remove(BO)).rejects.toThrow(/nothing was written/u);
    /* RED WHEN: a retirement is filed for a removal the chain did not carry. */
    expect(co.dir.seats.find((x) => x.seat === BO.seat)!.retired).toBeNull();
    expect(co.chain.has(BO.seat)).toBe(true);
    /* RED WHEN: a failed carrying out holds the removal up, or its retirement is filed twice. */
    expect((await co.deviceOf(ADA).remove(BO)).state).toBe('done');
    expect(co.chain.has(BO.seat)).toBe(false);
    expect(co.log.filter((x) => x.startsWith('file retirement'))).toHaveLength(1);
  });

  it('NO BAR ON CHANGING WHO IS SEATED RISES WHILE A REMOVAL IS APPROVED AND NOT YET CARRIED OUT', async () => {
    const co = aCompany();
    await co.deviceOf(ADA).remove(BO);
    co.approvedOnTheChain();
    const { changeThresholdOnDevice } = await import('./company-change-on-device.js');
    /* RED WHEN: the account's threshold is raised past the bar while a removal is approved, taking back the approvals it has. */
    await expect(
      changeThresholdOnDevice(co.deviceOf(CY).doors, { viewingKey: KEY, newThreshold: 3, seated: 3 })
    ).rejects.toThrow(/while a removal of a signer is approved/u);
    /* The control: a threshold at the bar waits for nothing. */
    await expect(
      changeThresholdOnDevice(co.deviceOf(CY).doors, { viewingKey: KEY, newThreshold: 2, seated: 3 })
    ).resolves.toBeDefined();
  });

  it("EVERY CHANGE THAT RAISES THE BAR WAITS FOR AN APPROVED REMOVAL: A VAULT'S THRESHOLD, THE POLICY BAR, AND A POLICY WHOSE HIGHEST BAND WAS NOT GIVEN", async () => {
    const co = aCompany();
    await co.deviceOf(ADA).remove(BO);
    co.approvedOnTheChain();
    const doors = co.deviceOf(CY).doors;
    const vault = 'fa'.repeat(32);
    /* RED WHEN: a vault's own approvals above the seat bar are raised while a removal is approved, raising the bar with them. */
    await expect(
      governOnDevice(doors, {
        viewingKey: KEY,
        change: { kind: 'vault-threshold', vault, threshold: '3' },
        summary: 'vault',
        body: { vault: vault as Hex, newThreshold: 3 }
      })
    ).rejects.toThrow(/while a removal of a signer is approved/u);
    /* RED WHEN: the approvals a policy change needs are raised past the seat bar while a removal is approved. */
    const policyDoors: PolicyGovernanceDoors = {
      ...doors,
      builder: {
        ...doors.builder,
        policyBarKey: async () => {
          throw new Error('the removal is refused before the bar key is read');
        }
      }
    };
    await expect(setPolicyBarOnDevice(policyDoors, { viewingKey: KEY, newBar: 3, seated: 3 })).rejects.toThrow(
      /while a removal of a signer is approved/u
    );
    /* RED WHEN: a spending policy whose highest band this device was not given is taken as raising no bar. */
    await expect(
      governOnDevice(doors, {
        viewingKey: KEY,
        change: { kind: 'spending-policy', vault, assetKey: '0b'.repeat(32), commitment: '0c'.repeat(32) },
        summary: 'policy',
        body: { vault: vault as Hex, assetKey: '0b'.repeat(32), commitment: '0c'.repeat(32) }
      })
    ).rejects.toThrow(/while a removal of a signer is approved/u);
    expect(co.log).toEqual(['raise remove bo']);
    /* The control: a policy whose highest band is at the seat bar waits for nothing here, and is raised, which is Cy's approval (carrying it out is the policy page's). */
    const before = co.log.length;
    await governOnDevice(doors, {
      viewingKey: KEY,
      change: { kind: 'spending-policy', vault, assetKey: '0b'.repeat(32), commitment: '0c'.repeat(32) },
      summary: 'policy',
      body: { vault: vault as Hex, assetKey: '0b'.repeat(32), commitment: '0c'.repeat(32) },
      highestBand: 2,
      bandsInForce: async () => []
    }).catch(() => undefined);
    expect(co.log.slice(before)).toHaveLength(1);
    expect(co.log.at(-1)).toMatch(/^raise /u);
  });

  it('A SEAT RETIRED IN THE DIRECTORY THAT THE CHAIN STILL HOLDS IS A REMOVAL UNDER WAY, WITH NO REMOVAL RAISED', async () => {
    const co = aCompany();
    co.dir = {
      ...co.dir,
      seats: co.dir.seats.map((x) => (x.seat === BO.seat ? { ...x, retired: true as const } : x))
    };
    const { changeThresholdOnDevice } = await import('./company-change-on-device.js');
    /* RED WHEN: a retired seat the chain still holds is not read as a removal under way once its proposal is gone. */
    await expect(
      changeThresholdOnDevice(co.deviceOf(CY).doors, { viewingKey: KEY, newThreshold: 3, seated: 3 })
    ).rejects.toThrow(/while a signer's seat is retired in the company's directory and the chain still holds it/u);
    expect(co.log).toEqual([]);
  });

  it("A RETIRED SEAT THE CHAIN STILL HOLDS, WHOSE REMOVAL'S RAISE THE RECORDS READ COULD NOT REACH, IS LEAVING WITH NOTHING OF IT BELIEVED, AND SAYS SO", async () => {
    const co = aCompany();
    const bo = BO.signing.publicKey.toLowerCase();
    const cy = co.deviceOf(CY).doors;
    /* The control: before its retirement, the seat is not leaving. */
    expect([...(await leavingBoundariesHere(cy, KEY)).boundaries.keys()]).toEqual([]);
    co.dir = {
      ...co.dir,
      seats: co.dir.seats.map((x) => (x.seat === BO.seat ? { ...x, retired: true as const } : x))
    };
    expect([...(co.here().records.leftUnchecked ?? [])]).toEqual([bo]);
    const read = await leavingBoundariesHere(cy, KEY);
    /* RED WHEN: a retired seat the records read left unchecked is given an empty boundary without being named unchecked. */
    expect([read.boundaries.get(bo), [...read.unchecked]]).toEqual([{}, [bo]]);
    /* RED WHEN: what that seat raised is judged against a boundary this device could not work out, in other words. */
    await expect(refuseWhatALeaverFiledHere(cy, KEY, 'prp_raised_by_bo', { filedBy: bo })).rejects.toThrow(
      RAISE_NOT_CHECKED
    );
  });

  it("A LEAVER'S VERSION THIS DEVICE CANNOT JUDGE AT ITS RAISE IS REFUSED IN THOSE WORDS, NEVER PASSED OVER FOR THE ONE BELOW IT", async () => {
    const co = aCompany();
    const pool = `vault:${'ff'.repeat(32)}:pool`;
    const below = {
      version: 5,
      digest: '05'.repeat(32) as Hex,
      filedBy: ADA.signing.publicKey,
      batch: 1,
      dirVersion: 1
    };
    co.history.set(`vault:pool:${'ff'.repeat(32)}`, [below]);
    co.leaverFilesPool(6);
    await co.deviceOf(ADA).remove(BO);
    expect((await co.deviceOf(CY).remove(BO)).state).toBe('done');
    co.checksShort();
    expect([...(co.here().records.leftUnchecked ?? [])]).toEqual([BO.signing.publicKey.toLowerCase()]);
    const judge = judgeIn(co.here());
    const read = {
      store: 'vault' as const,
      kind: 'pool' as const,
      id: 'ff'.repeat(32),
      version: 5,
      digest: below.digest
    };
    /* RED WHEN: a version this device could not judge at its filer's raise is passed over as one filed past the boundary. */
    expect(judge.pastItsBoundary!(BO.signing.publicKey, pool, 6)).toBe(false);
    /* RED WHEN: the version below it is taken as the newest in silence, or refused in words that blame the service. */
    expect(judge(ADA.signing.publicKey, 'pool', pool, read, true)).toBe(RAISE_NOT_CHECKED);
    /* The control: read as an older version, not the newest, it is believed. */
    expect(judge(ADA.signing.publicKey, 'pool', pool, read)).toBeNull();
  });

  it('A REMOVAL FILED WITH THE SERVICE AND NEVER RAISED ON THE CHAIN SETS NO BOUNDARY: NOTHING IS PASSED OVER, NO POLICY IS REFUSED, NO BAR RISE WAITS', async () => {
    const co = aCompany();
    await co.deviceOf(ADA).remove(BO);
    co.approvedOnTheChain();
    const cy = co.deviceOf(CY).doors;
    /* The control: raised and approved on the chain, the removal sets its boundary. */
    expect([...(await leavingBoundariesHere(cy, KEY)).boundaries.keys()]).toEqual([BO.signing.publicKey]);
    co.neverRaisedOnTheChain();
    /* RED WHEN: a removal the chain never held sets a boundary every device passes the seat's versions over by. */
    expect([...(await leavingBoundariesHere(cy, KEY)).boundaries.keys()]).toEqual([]);
    /* RED WHEN: a policy filed by a seat a removal the chain never held is about is refused as a leaving seat's. */
    expect([...(await seatsLeavingHere(cy, KEY))]).toEqual([]);
    const { changeThresholdOnDevice } = await import('./company-change-on-device.js');
    /* RED WHEN: a removal the chain never held holds a rise of the bar up (here the rise is raised, and the test's chain shows nothing more). */
    const rise = await changeThresholdOnDevice(cy, { viewingKey: KEY, newThreshold: 3, seated: 3 }).catch(
      (e: unknown) => e
    );
    expect(rise instanceof Error ? rise.message : '').not.toMatch(/while a removal of a signer is (raised|approved)/u);
    expect(co.log.filter((x) => x.startsWith('raise'))).toHaveLength(2);
  });

  it('A LEAF THE DIRECTORY HOLDS NO ENTRY FOR IS REMOVED WITH NO RETIREMENT', async () => {
    const co = aCompany({ onlyOnTheChain: [DEE] });
    await co.deviceOf(ADA).remove(DEE);
    expect((await co.deviceOf(CY).remove(DEE)).state).toBe('done');
    /* RED WHEN: a leaf with no directory entry can never be removed, or is removed with a retirement nothing can believe. */
    expect(co.log).toEqual(['raise remove dee', 'approve by cy', 'carry removeSignerAndSetThreshold removing']);
    expect(co.chain.has(DEE.seat)).toBe(false);
  });

  it('A REMOVAL RAISED WITH NO RETIREMENT FOR A SEAT WHOSE ENTRY LANDS BEFORE IT IS CARRIED IS NOT CARRIED, SO NO SEAT LEAVES UNRETIRED', async () => {
    const co = aCompany({ onlyOnTheChain: [DEE] });
    await co.deviceOf(ADA).remove(DEE);
    co.approvedOnTheChain();
    co.dir = { ...co.dir, version: co.dir.version + 1, seats: [...co.dir.seats, seatOf(DEE)] };
    /* RED WHEN: the carry does not judge the removal's terms again, so a seat with an entry leaves with no retirement and keeps every later key. */
    await expect(co.deviceOf(ADA).remove(DEE)).rejects.toThrow(
      /carries no retirement for a seat the company's directory holds an entry for/u
    );
    expect(co.log.filter((x) => x.startsWith('carry'))).toEqual([]);
    expect(co.chain.has(DEE.seat)).toBe(true);
  });
});
