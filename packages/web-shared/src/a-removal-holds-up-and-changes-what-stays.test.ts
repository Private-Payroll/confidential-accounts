/** What a removal holds up while it is raised and approved, and what the devices that stay change once it is done. */

import { type Hex } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import type { PrivatePaymentOrderOnTheWire } from 'vaults-core/midnight/private-payment-wire.js';
import { type ManifestEntry } from 'vaults-core/midnight/record-manifest.js';
import { accountAddressFrom } from 'vaults-core/testing/branded-ids.js';
import { describe, expect, it, vi } from 'vitest';

import {
  ACC,
  aCompany,
  ADA,
  BO,
  CY,
  DEE,
  KEY,
  onDevice,
  opensTheRound,
  POLICY,
  removalOf,
  seams
} from './a-signer-is-removed-from-the-devices.test-support.js';
import { governOnDevice } from './company-change-on-device.js';
import { approveOnDevice } from './proposal-approved-on-device.js';
import { FiledNotEntered, recordsEnteredFor } from './record-entered-here.js';
import { believedFilerHere, NotOpenedOnThisDevice } from './round-opened-here.js';
import { chargeTheRunHere } from './run-charged-here.js';
import type { CompanyRecordsHere } from './run-rebuilt-here.js';
import { leavingBoundariesHere, LeavingNotRead, seatsLeavingHere } from './seats-leaving-here.js';
import { removeSignerOnDevice } from './signer-removed-on-device.js';
import { aWorkerAnswering } from './testing/a-worker-that-answers-only-what-a-test-hands-it.js';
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

/** What a charge reads of the page: the company's records, and a worker and an indexer that answer nothing. */
const chargeDoorsOver = (records: CompanyRecordsHere): Parameters<typeof chargeTheRunHere>[0] => ({
  records,
  accountId: ACC,
  viewingKey: KEY,
  handOver: { path: 'chain' },
  account: accountAddressFrom('cc'.repeat(32)),
  indexer: async () => null,
  builder: aWorkerAnswering({}),
  provingKeysMissing: async () => [],
  sleep: async () => undefined
});
const ORDER: PrivatePaymentOrderOnTheWire = {
  asset: '0b'.repeat(32),
  form: 'shielded',
  symbol: 'T',
  vault: 'fa'.repeat(32),
  proposal: '0f'.repeat(32),
  salt: '5a'.repeat(32),
  root: '9a'.repeat(32),
  payees: '0',
  opensAt: '0',
  closesAt: '0',
  payments: []
};

describe('A REMOVAL FREEZES NOTHING UNTIL IT IS APPROVED', () => {
  const policyRead = (version: number) => ({
    store: 'company' as const,
    kind: 'spending-policy' as const,
    id: 'pol_1',
    version,
    digest: version.toString(16).padStart(2, '0').repeat(32) as Hex
  });

  it('A REMOVAL RAISED AND NOT YET APPROVED FREEZES NOTHING: WHAT THE LEAVER FILES IS ANCHORED AND BELIEVED, AND THE BAR MAY RISE', async () => {
    const co = aCompany();
    await co.deviceOf(ADA).remove(BO);
    const cy = co.deviceOf(CY);
    /* RED WHEN: a raised, unapproved removal counts as leaving. */
    expect([...(await leavingBoundariesHere(cy.doors, KEY)).boundaries.keys()]).toEqual([]);
    expect([...(await seatsLeavingHere(cy.doors, KEY, true))]).toEqual([]);
    co.leaverFilesAgain(2);
    await cy.doors.anchorDirectory!();
    /* RED WHEN: a staying device leaves what the leaver files unanchored while their removal waits for its approvals. */
    expect(co.history.get(POLICY)!.map((v) => v.version)).toEqual([1, 2]);
    const here = co.here();
    /* RED WHEN: a staying device does not believe what the leaver filed while their removal waits for its approvals. */
    expect(
      judgeIn({
        ...here,
        records: { ...here.records, leaving: (await leavingBoundariesHere(cy.doors, KEY)).boundaries }
      })(BO.signing.publicKey, 'spending-policy', 'spending-policy:pol_1', policyRead(2))
    ).toBeNull();
    const { changeThresholdOnDevice } = await import('./company-change-on-device.js');
    /* RED WHEN: a removal waiting for its approvals holds a rise of the bar up. */
    const rise = await changeThresholdOnDevice(cy.doors, { viewingKey: KEY, newThreshold: 3, seated: 3 }).catch(
      (e: unknown) => e
    );
    expect(rise instanceof Error ? rise.message : '').not.toMatch(/while a removal of a signer/u);
    expect(co.log.filter((x) => x.startsWith('raise'))).toHaveLength(2);
  });

  it('A BAR THAT RISES AFTER A REMOVAL IS RAISED IS JUDGED BY THE CHAIN: DEVICES APPROVE IT AT THE BAR ITS RAISE HELD, AND IT IS CARRIED ONLY AT THE BAR NOW', async () => {
    const co = aCompany();
    await co.deviceOf(ADA).remove(BO);
    co.barRisesTo(3);
    /* RED WHEN: a retirement is judged against a bar that rose after its removal was raised, so the removal can never be approved. */
    expect((await co.deviceOf(CY).remove(BO)).state).toBe('waiting-for-approvals');
    /* RED WHEN: the removal is carried with fewer approvals than the bar the account holds now. */
    expect(co.chain.has(BO.seat)).toBe(true);
  });

  it('A REMOVAL IS LEAVING ONCE THE CHAIN COUNTS THE HIGHER OF THE SEAT BAR NOW AND THE APPROVALS IT WAS RAISED NEEDING', async () => {
    const co = aCompany({ bar: 2 });
    await co.deviceOf(ADA).remove(BO);
    const cy = co.deviceOf(CY).doors;
    co.approvedOnTheChain(2);
    expect([...(await seatsLeavingHere(cy, KEY))]).toEqual([BO.signing.publicKey]);
    co.raisedNeeding(3);
    /* RED WHEN: the approvals the chain's hold says the removal needed when it was raised are not counted, so a threshold lowered since makes it leaving early. */
    expect([...(await seatsLeavingHere(cy, KEY))]).toEqual([]);
    co.approvedOnTheChain(3);
    expect([...(await seatsLeavingHere(cy, KEY))]).toEqual([BO.signing.publicKey]);
    co.raisedNeeding(1);
    co.approvedOnTheChain(1);
    /* RED WHEN: a removal below the seat bar now counts as leaving because it was raised needing fewer. */
    expect([...(await seatsLeavingHere(cy, KEY))]).toEqual([]);
  });

  it('AN APPROVED REMOVAL A LATER REMOVAL OUTRAN IS NOT LEAVING', async () => {
    const co = aCompany({ seated: [ADA, BO, CY, DEE] });
    await co.deviceOf(ADA).remove(BO);
    co.approvedOnTheChain();
    const cy = co.deviceOf(CY).doors;
    expect([...(await seatsLeavingHere(cy, KEY))]).toEqual([BO.signing.publicKey]);
    co.anotherRemovalCarried();
    /* RED WHEN: a removal the account will never carry out, since a signer left after it was raised, counts as leaving. */
    expect([...(await seatsLeavingHere(cy, KEY))]).toEqual([]);
  });

  it('AN APPROVED REMOVAL IS CARRIED OUT BY ANY STAYING DEVICE, ONE THAT NEITHER RAISED NOR APPROVED IT INCLUDED', async () => {
    const co = aCompany({ seated: [ADA, BO, CY, DEE] });
    await co.deviceOf(ADA).remove(BO);
    co.approvedOnTheChain(2);
    /* RED WHEN: an approved removal waits for the device that raised or approved it to carry it out. */
    expect((await co.deviceOf(DEE).remove(BO)).state).toBe('done');
    expect(co.chain.has(BO.seat)).toBe(false);
    /* Ada's raise was her approval. */
    expect(co.log.filter((x) => x.startsWith('approve'))).toEqual([]);
    expect(co.log.filter((x) => x.startsWith('carry'))).toEqual(['carry removeSignerAndSetThreshold removing']);
  });

  it("A SEAT WHOSE REMOVAL WAITS FOR ITS APPROVALS STILL CHANGES THE COMPANY'S KEY; ONE WHOSE REMOVAL IS APPROVED DOES NOT", async () => {
    const after = async (approved: boolean) => {
      const co = aCompany({ seated: [ADA, BO, CY, DEE] });
      await co.deviceOf(ADA).remove(BO);
      expect((await co.deviceOf(CY).remove(BO)).state).toBe('done');
      await co.deviceOf(ADA).remove(CY);
      if (approved) co.approvedOnTheChain();
      return (await co.deviceOf(CY, { changesTheKey: true }).remove(BO)).rotation;
    };
    /* RED WHEN: a seat under a removal still waiting for its approvals is kept from changing the company's key. */
    expect(await after(false)).toMatchObject({ state: 'rotated', epoch: 1 });
    /* RED WHEN: a seat under an approved removal changes the company's key. */
    expect(await after(true)).toMatchObject({
      state: 'not-this-seat',
      why: expect.stringMatching(/removal of this seat is approved/u)
    });
  });

  it('A PROPOSAL OR RUN RAISED BY A SEAT WHOSE REMOVAL IS RAISED IS NOT APPROVED OR CARRIED OUT FROM A STAYING DEVICE', async () => {
    const co = aCompany();
    await co.deviceOf(ADA).remove(BO);
    const cy = co.deviceOf(CY).doors;
    const run = co.raisedBy(BO);
    /* RED WHEN: a staying device approves a run raised by a seat whose removal is raised. */
    await expect(approveOnDevice(cy, { round: run, viewingKey: KEY })).rejects.toThrow(
      /raised by a signer whose removal is raised/u
    );
    const change = { kind: 'threshold', threshold: '2' } as const;
    co.raisedBy(BO, change);
    const govern = () => governOnDevice(cy, { viewingKey: KEY, change, summary: 'theirs', body: { newThreshold: 2 } });
    /* RED WHEN: a staying device approves a change raised by a seat whose removal is raised. */
    await expect(govern()).rejects.toThrow(/raised by a signer whose removal is raised/u);
    co.approvedOnTheChain(1);
    /* RED WHEN: a staying device carries out a change raised by a seat whose removal is raised. */
    await expect(govern()).rejects.toThrow(/raised by a signer whose removal is raised/u);
    expect(co.log.filter((x) => x.startsWith('approve by cy') || x.startsWith('carry'))).toEqual([]);
    /* The control: a run a staying seat raised is approved. */
    const ours = co.raisedBy(ADA);
    await approveOnDevice(cy, { round: ours, viewingKey: KEY });
    expect(co.log.at(-1)).toBe('approve by cy');
  });

  it('A REMOVAL FILED BY A SEAT UNDER A RAISED REMOVAL IS APPROVED AND CARRIED OUT FROM A STAYING DEVICE, AND A RUN THE SAME SEAT FILES STAYS REFUSED', async () => {
    const co = aCompany({ seated: [ADA, BO, CY, DEE], bar: 3 });
    await co.deviceOf(ADA).remove(BO);
    const cy = co.deviceOf(CY);
    /* Bo, whose removal Ada raised, files the removal of Ada, the seat that raised it. */
    await co.deviceOf(BO).remove(ADA);
    /* RED WHEN: a removal filed by a seat under a raised removal is refused for who filed it, so that seat can hold every other signer's removal off. */
    expect((await cy.remove(ADA)).state).toBe('waiting-for-approvals');
    expect(co.log).toContain('approve by cy');
    /* RED WHEN: runs are exempted with the removals: a run the same seat files is approved. */
    const run = co.raisedBy(BO);
    await expect(approveOnDevice(cy.doors, { round: run, viewingKey: KEY })).rejects.toThrow(
      /raised by a signer whose removal is raised/u
    );
    /* RED WHEN: a removal filed by a seat under a raised removal is approved but not carried out. */
    expect((await co.deviceOf(DEE).remove(ADA)).state).toBe('done');
    expect(co.chain.has(ADA.seat)).toBe(false);
  });

  it("A REMOVAL THE LEAVER FILED AND LEFT OPEN, PAST ITS RETIREMENT, HOLDS NOTHING UP ONCE THE CHAIN NO LONGER SEATS THE LEAVER: A STAYER'S RUN IS APPROVED", async () => {
    const co = aCompany({ bar: 2 });
    await co.deviceOf(ADA).remove(BO);
    expect((await co.deviceOf(CY).remove(BO)).state).toBe('done');
    expect(co.chain.has(BO.seat)).toBe(false);
    /* Bo's removal of Ada, who raised his removal, is open on the chain and anchored after his retirement. */
    const counter = co.raisedBy(BO, removalOf(ADA), { anchored: true });
    const cy = co.deviceOf(CY).doors;
    /* From here a proposal opens as the real check of its filer says, over the directory and the chain as they stand now. */
    const opens = seams.opens;
    seams.opens = async (id) => {
      const r = co.rounds.get(id)!;
      await believedFilerHere(cy.records!, ACC, r.filing!);
      return r.opened;
    };
    try {
      await expect(seams.opens(counter.id)).rejects.toMatchObject({ passedOver: true });
      const run = co.raisedBy(ADA, undefined, { anchored: true });
      /* RED WHEN: a removal its leaver filed past their retirement, once the chain no longer seats them, still makes every staying device refuse to know who is leaving. */
      expect(await approveOnDevice(cy, { round: run, viewingKey: KEY })).toMatchObject({ id: run.id });
    } finally {
      seams.opens = opens;
    }
  });

  it("A PROPOSAL THAT DOES NOT OPEN FOR ANY OTHER REASON STILL STOPS A STAYER'S RUN: ONE NOBODY ENTERED, OR ONE FILED PAST ITS RETIREMENT BY A SEAT THE CHAIN STILL HOLDS", async () => {
    const opens = seams.opens;
    try {
      const co = aCompany({ bar: 2 });
      await co.deviceOf(ADA).remove(BO);
      const cy = co.deviceOf(CY).doors;
      seams.opens = async (id) => {
        const r = co.rounds.get(id)!;
        await believedFilerHere(cy.records!, ACC, r.filing!);
        return r.opened;
      };
      /* Ada's own seat filed a proposal the company's records never entered. */
      co.raisedBy(ADA, removalOf(CY));
      const run = co.raisedBy(ADA, undefined, { anchored: true });
      /* RED WHEN: a proposal that does not open for a reason other than its leaver filing it past their retirement is read as naming nobody leaving. */
      await expect(approveOnDevice(cy, { round: run, viewingKey: KEY })).rejects.toThrow(/could not be read in full/u);

      const again = aCompany({ bar: 2 });
      const cyAgain = again.deviceOf(CY).doors;
      seams.opens = async (id) => {
        const r = again.rounds.get(id)!;
        await believedFilerHere(cyAgain.records!, ACC, r.filing!);
        return r.opened;
      };
      /* Bo's seat is retired in the directory, and the chain still holds it: his removal has not been carried out. */
      again.raisedBy(BO, removalOf(ADA), { anchored: true });
      again.dir = {
        ...again.dir,
        seats: again.dir.seats.map((x) => (x.seat === BO.seat ? { ...x, retired: true as const } : x))
      };
      const second = again.raisedBy(ADA, undefined, { anchored: true });
      /* RED WHEN: a proposal past its filer's retirement is read as naming nobody leaving while the chain still seats that filer. */
      await expect(approveOnDevice(cyAgain, { round: second, viewingKey: KEY })).rejects.toThrow(
        /could not be read in full/u
      );
    } finally {
      seams.opens = opens;
    }
  });

  it("A PROPOSAL A LEAVER HAD ANCHORED BEFORE THEIR REMOVAL WAS RAISED THAT DOES NOT OPEN FOR ANOTHER REASON STILL STOPS A STAYER'S RUN, ONCE THE CHAIN NO LONGER SEATS THEM", async () => {
    const co = aCompany({ bar: 2 });
    /* Bo's run, anchored before his removal was raised: inside what his retirement keeps. */
    const kept = co.raisedBy(BO, undefined, { anchored: true });
    await co.deviceOf(ADA).remove(BO);
    expect((await co.deviceOf(CY).remove(BO)).state).toBe('done');
    expect(co.chain.has(BO.seat)).toBe(false);
    const cy = co.deviceOf(CY).doors;
    const opens = seams.opens;
    seams.opens = async (id) => {
      const r = co.rounds.get(id)!;
      await believedFilerHere(cy.records!, ACC, r.filing!);
      return r.opened;
    };
    try {
      /* The service serves it changed from what Bo's seat signed. */
      const served = co.rounds.get(kept.id)!;
      served.filing = { ...served.filing!, digest: 'ee'.repeat(32) };
      const refusal = await seams.opens(kept.id).catch((e: unknown) => e);
      expect(refusal).toBeInstanceOf(NotOpenedOnThisDevice);
      expect(refusal instanceof NotOpenedOnThisDevice ? refusal.passedOver : null).toBeUndefined();
      expect(messageOf(refusal)).not.toMatch(/later than the last version that seat filed before it left/u);
      const run = co.raisedBy(ADA, undefined, { anchored: true });
      /* RED WHEN: any refusal of a retired seat's proposal the chain no longer seats is read as passed over, so a proposal the service withheld or changed no longer stops who is leaving being known. */
      await expect(approveOnDevice(cy, { round: run, viewingKey: KEY })).rejects.toThrow(/could not be read in full/u);
    } finally {
      seams.opens = opens;
    }
  });

  it('A RUN THE LEAVER RAISED, APPROVED WITHOUT A STAYING DEVICE, IS NOT CHARGED TO ITS PERIOD FROM A STAYING DEVICE', async () => {
    const co = aCompany();
    await co.deviceOf(ADA).remove(BO);
    const run = co.raisedBy(BO, undefined, { anchored: true });
    co.approvedOnTheChain(2);
    const cy = co.deviceOf(CY).doors;
    const records = { ...cy.records!, proposals: () => cy.service.sealedProposals!(ACC) };
    const charge = (proposalId: string) => chargeTheRunHere(chargeDoorsOver(records), { order: ORDER, proposalId });
    /* RED WHEN: a staying device charges a run raised by a seat whose removal is raised. */
    await expect(charge(run.id)).rejects.toThrow(/raised by a signer whose removal is raised/u);
    /* The control: a run a staying seat raised goes past who raised it (and stops here at the policy this test gives none of). */
    const ours = co.raisedBy(ADA, undefined, { anchored: true });
    co.approvedOnTheChain(2);
    const other = await charge(ours.id).catch((e: unknown) => e);
    expect(other instanceof Error ? other.message : '').not.toMatch(/raised by a signer whose removal is raised/u);
  });

  it('A RUN A SEAT RAISED BEFORE ITS OWN REMOVAL WAS RAISED IS STILL APPROVED, CHARGED AND PAID FROM A STAYING DEVICE', async () => {
    const co = aCompany();
    /* Ada raises this month's run; it is approved and charged, and some of its people are paid. */
    const run = co.raisedBy(ADA, undefined, { anchored: true });
    co.approvedOnTheChain(2);
    /* Bo then raises Ada's removal. */
    await co.deviceOf(BO).remove(ADA);
    const cy = co.deviceOf(CY).doors;
    const records = { ...cy.records!, proposals: () => cy.service.sealedProposals!(ACC) };
    /* RED WHEN: a staying device refuses to approve a run raised before its raiser's removal was raised, which is within the boundary that removal signed. */
    expect(await approveOnDevice(cy, { round: run, viewingKey: KEY })).toMatchObject({ id: run.id });
    /* RED WHEN: such a run is refused at the charge, or before a payment of the people not yet paid. */
    const charged = await chargeTheRunHere(chargeDoorsOver(records), { order: ORDER, proposalId: run.id }).catch(
      (e: unknown) => e
    );
    expect(charged instanceof Error ? charged.message : '').not.toMatch(/raised by a signer whose removal is raised/u);
    await expect(onDevice.refuseARunALeaverRaisedHere(records, ACC, KEY, run.id)).resolves.toBeUndefined();
    /* The control: a run Ada raises after her removal was raised is past its boundary, and refused. */
    const after = co.raisedBy(ADA, undefined, { anchored: true });
    await expect(onDevice.refuseARunALeaverRaisedHere(records, ACC, KEY, after.id)).rejects.toThrow(
      /raised by a signer whose removal is raised/u
    );
    await expect(approveOnDevice(cy, { round: after, viewingKey: KEY })).rejects.toThrow(
      /raised by a signer whose removal is raised/u
    );
  });

  it('A REMOVAL A LATER REMOVAL OUTRAN HOLDS NOTHING THE SEAT IT IS ABOUT RAISED', async () => {
    const co = aCompany({ seated: [ADA, BO, CY, DEE] });
    await co.deviceOf(ADA).remove(BO);
    co.anotherRemovalCarried();
    const run = co.raisedBy(BO);
    /* RED WHEN: a removal the account will never carry out still holds the runs of the seat it is about. */
    expect(await approveOnDevice(co.deviceOf(CY).doors, { round: run, viewingKey: KEY })).toMatchObject({ id: run.id });
  });

  it('WHO RAISED A PROPOSAL IS READ FROM THE RECORD THIS DEVICE BELIEVED, AND ONE WITH NO SIGNED FILER, OR WHERE WHO IS LEAVING CANNOT BE READ, IS REFUSED', async () => {
    const co = aCompany();
    await co.deviceOf(ADA).remove(BO);
    const cy = co.deviceOf(CY).doors;
    const run = co.raisedBy(BO);
    co.servesNoFilings();
    /* RED WHEN: a service that leaves the filing out of a second read gets a leaver's run approved. */
    await expect(approveOnDevice(cy, { round: run, viewingKey: KEY })).rejects.toThrow(
      /raised by a signer whose removal is raised/u
    );
    /* RED WHEN: a proposal whose believed record names no signed filer is approved. */
    const unnamed = co.raisedBy(ADA, undefined, { believedFiler: false });
    await expect(approveOnDevice(cy, { round: unnamed, viewingKey: KEY })).rejects.toThrow(
      /who raised it cannot be said/u
    );
    /* RED WHEN: a device that cannot read where the proposals stand on the chain reads nobody as leaving, and approves. */
    const ours = co.raisedBy(ADA);
    await expect(
      approveOnDevice(
        { ...cy, records: { ...cy.records!, roundsOnChain: undefined } },
        {
          round: ours,
          viewingKey: KEY
        }
      )
    ).rejects.toThrow(/Read the chain again/u);
  });

  it('AN OPEN PROPOSAL OF A KIND THIS DEVICE DOES NOT ACT ON HOLDS NO APPROVAL UP; ONE THAT DOES NOT OPEN AT ALL DOES', async () => {
    const co = aCompany();
    const cy = co.deviceOf(CY).doors;
    const other = co.raisedBy(BO);
    const ours = co.raisedBy(ADA, undefined, { anchored: true });
    const opens = seams.opens;
    try {
      seams.opens = async (id) => {
        if (id === other.id)
          throw new NotOpenedOnThisDevice("This proposal pays nothing: it sets up one of the company's vaults.", {
            kind: 'payroll'
          });
        return opens(id);
      };
      /* RED WHEN: an open proposal whose sealed record names another kind than a removal stops every approval, read as one that might be. */
      expect(await approveOnDevice(cy, { round: ours, viewingKey: KEY })).toMatchObject({ id: ours.id });
      seams.opens = async (id) => {
        if (id === other.id) throw new Error('this proposal does not open on this device');
        return opens(id);
      };
      /* RED WHEN: an open proposal this device cannot open at all is read as no removal where who is leaving must be known. */
      await expect(approveOnDevice(cy, { round: ours, viewingKey: KEY })).rejects.toThrow(
        /could not be read in full: proposal \S+ did not open on this device .*Nothing was sent\.$/u
      );
    } finally {
      seams.opens = opens;
    }
  });

  it('A RUN THAT FAILS ITS OWN CHECKS DOES NOT HOLD UP THE APPROVAL OF ANOTHER PROPOSAL, SINCE WHO IS LEAVING IS READ FROM ITS KIND ALONE', async () => {
    const co = aCompany();
    const cy = co.deviceOf(CY).doors;
    const other = co.raisedBy(BO);
    const ours = co.raisedBy(ADA, undefined, { anchored: true });
    const opens = seams.opens;
    try {
      seams.opens = async (id, onlyKind) => {
        if (id !== other.id) return opens(id, onlyKind);
        if (onlyKind === 'remove-signer')
          throw new NotOpenedOnThisDevice('not the kind asked for.', { kind: 'payroll' });
        throw new NotOpenedOnThisDevice(
          "What the company's record of this proposal says it pays is not what this device builds the run to pay."
        );
      };
      /* RED WHEN: who is leaving is read by opening every open proposal with all its own checks, so one run that fails its payable check refuses every other approval. */
      expect(await approveOnDevice(cy, { round: ours, viewingKey: KEY })).toMatchObject({ id: ours.id });
    } finally {
      seams.opens = opens;
    }
  });

  it("A RUN IS NOT CHARGED OR PAID WHERE THE PAGE GIVES NO PROPOSALS, OR THE COMPANY'S RECORDS HOLD NO BELIEVED FILING OF IT", async () => {
    const co = aCompany();
    const cy = co.deviceOf(CY).doors;
    const run = co.raisedBy(ADA, undefined, { anchored: true });
    /* RED WHEN: a page with no proposals door charges or pays a run without knowing who raised it. */
    await expect(onDevice.refuseARunALeaverRaisedHere(cy.records!, ACC, KEY, run.id)).rejects.toThrow(
      /cannot read the company's proposals/u
    );
    const records = { ...cy.records!, proposals: () => cy.service.sealedProposals!(ACC) };
    const unanchored = co.raisedBy(ADA);
    /* RED WHEN: a run whose proposal the company's records do not believe as its seat filed it is charged or paid. */
    await expect(onDevice.refuseARunALeaverRaisedHere(records, ACC, KEY, unanchored.id)).rejects.toThrow(
      /does not believe/u
    );
    /* RED WHEN: a run the company's records do not list is charged or paid. */
    await expect(onDevice.refuseARunALeaverRaisedHere(records, ACC, KEY, 'prp_notlisted0000')).rejects.toThrow(
      /hold no proposal by that name/u
    );
    /* The control: a run whose record is anchored as its seat filed it goes ahead. */
    await expect(onDevice.refuseARunALeaverRaisedHere(records, ACC, KEY, run.id)).resolves.toBeUndefined();
  });

  it('AN UNREAD SEAT BAR REFUSES WHO IS LEAVING WHERE IT MUST BE KNOWN IN FULL, AND OTHERWISE COUNTS EVERY RAISED REMOVAL AS APPROVED', async () => {
    const co = aCompany();
    await co.deviceOf(ADA).remove(BO);
    co.seatBarUnread();
    const cy = co.deviceOf(CY).doors;
    /* RED WHEN: a read of who is leaving that must be whole answers without the seat bar. */
    await expect(seatsLeavingHere(cy, KEY, true)).rejects.toThrow(LeavingNotRead);
    /* RED WHEN: an unread seat bar reads a raised removal as nobody leaving. */
    expect([...(await seatsLeavingHere(cy, KEY))]).toEqual([BO.signing.publicKey]);
  });
});

describe("THE COMPANY'S KEY CHANGED ONCE A REMOVAL IS DONE", () => {
  it("THE LEAVING SEAT'S DEVICE NEVER CHANGES THE KEY, EVEN WHEN IT CARRIES ITS OWN REMOVAL; A STAYING DEVICE FINISHING THE REMOVAL THE CHAIN CARRIED OUT CHANGES IT", async () => {
    const co = aCompany();
    expect(await co.deviceOf(ADA, { changesTheKey: true }).remove(BO)).toMatchObject({
      state: 'waiting-for-approvals'
    });
    expect((await co.deviceOf(ADA, { changesTheKey: true }).remove(BO)).rotation).toBeUndefined();
    const carried = await co.deviceOf(BO, { changesTheKey: true }).remove(BO);
    /* RED WHEN: the leaving seat's device files a change of the company's key after carrying out its own removal. */
    expect(carried).toMatchObject({ state: 'done', rotation: { state: 'not-this-seat' } });
    expect(co.chain.has(BO.seat)).toBe(false);
    expect(co.log.filter((x) => x.startsWith('file rotation'))).toEqual([]);
    /* Ada's device opens the removal again: the chain no longer holds the leaf, and its retirement is anchored. */
    const finished = await co.deviceOf(ADA, { changesTheKey: true }).remove(BO);
    /* RED WHEN: a staying device finishing a removal the chain carried out does not change the key. */
    expect(finished).toMatchObject({ state: 'done', rotation: { state: 'rotated', epoch: 1, version: 5 } });
    expect(co.log.slice(-2)).toEqual(['file rotation 5', 'anchor the records']);
    /* RED WHEN: the change of the key does not follow the leaver's retirement, or opens another epoch than the first. */
    expect(co.dir.rotations?.map((r) => [r.epoch, r.after])).toEqual([[1, 4]]);
    /* RED WHEN: a change of the key is filed again once one follows the retirement. */
    expect((await co.deviceOf(CY, { changesTheKey: true }).remove(BO)).rotation).toEqual({ state: 'not-needed' });
  });

  it('WHO IS UNDER AN APPROVED REMOVAL IS READ IN FULL BEFORE THE KEY IS CHANGED, OR THE CHANGE WAITS', async () => {
    const co = aCompany();
    await co.deviceOf(ADA).remove(BO);
    co.approvedOnTheChain();
    const cy = co.deviceOf(CY).doors;
    expect([...(await seatsLeavingHere(cy, KEY, true))]).toEqual([BO.signing.publicKey]);
    const opens = seams.opens;
    seams.opens = async () => {
      throw new Error('this proposal does not open on this device');
    };
    try {
      /* The control: read for anything else, a removal this device cannot open is passed over. */
      expect([...(await seatsLeavingHere(cy, KEY))]).toEqual([]);
      /* RED WHEN: a removal this device cannot open is passed over when who is leaving must be known in full. */
      await expect(seatsLeavingHere(cy, KEY, true)).rejects.toThrow(LeavingNotRead);
    } finally {
      seams.opens = opens;
    }
    /* RED WHEN: a page that reads no proposals is read as no one leaving. */
    await expect(
      seatsLeavingHere({ ...cy, service: { ...cy.service, sealedProposals: undefined } }, KEY, true)
    ).rejects.toThrow(LeavingNotRead);
    /* RED WHEN: a page that cannot read where the proposals stand on the chain is read as no one leaving. */
    await expect(
      seatsLeavingHere({ ...cy, records: { ...cy.records!, roundsOnChain: undefined } }, KEY, true)
    ).rejects.toThrow(LeavingNotRead);
    await co.deviceOf(ADA).remove(BO);
    expect((await co.deviceOf(BO).remove(BO)).state).toBe('done');
    const stays = co.deviceOf(CY, { changesTheKey: true }).doors;
    const out = await removeSignerOnDevice(
      { ...stays, service: { ...stays.service, sealedProposals: undefined } },
      { viewingKey: KEY, leaf: BO.seat, name: 'bo' }
    );
    /* RED WHEN: a staying device that cannot read who is leaving changes the key once the removal is done. */
    expect(out).toMatchObject({
      state: 'done',
      rotation: { state: 'waits', why: expect.stringMatching(/could not be read in full/u) }
    });
    expect(co.log.filter((x) => x.startsWith('file rotation'))).toEqual([]);
  });

  it('A CHANGE OF THE KEY THAT FAILS LEAVES THE REMOVAL DONE', async () => {
    const co = aCompany();
    await co.deviceOf(ADA).remove(BO);
    const out = await co
      .deviceOf(CY, {
        changesTheKey: true,
        keyFiling: async () => {
          throw new Error('the service is down');
        }
      })
      .remove(BO);
    /* RED WHEN: a failed change of the key undoes, or throws over, the removal the chain carried out. */
    expect(out).toMatchObject({ state: 'done', rotation: { state: 'not-rotated', why: 'the service is down' } });
    expect(co.chain.has(BO.seat)).toBe(false);
    expect(co.dir.seats.find((x) => x.seat === BO.seat)!.retired).not.toBeNull();
  });
});

describe("THE LEAVING SEAT'S OWN DEVICE STOPS FILING ONCE ITS REMOVAL IS APPROVED", () => {
  it("THE LEAVER'S DEVICE FILES WHILE ITS REMOVAL WAITS FOR APPROVALS, THEN ENTERS NOTHING MORE, AND A STAYING SEAT'S DEVICE GOES ON", async () => {
    const co = aCompany();
    await co.deviceOf(ADA).remove(BO);
    const bo = co.deviceOf(BO).doors;
    /* RED WHEN: a removal raised and not yet approved stops the leaving seat's device filing. */
    expect(await onDevice.ownRemovalApprovedHere(bo, KEY)).toBeNull();
    co.approvedOnTheChain();
    /* RED WHEN: the leaving seat's device is not told that its removal is approved. */
    expect(await onDevice.ownRemovalApprovedHere(bo, KEY)).toMatch(/removal of this signer's seat is approved/u);
    expect(await onDevice.ownRemovalApprovedHere(co.deviceOf(CY).doors, KEY)).toBeNull();
    expect([...(await seatsLeavingHere(co.deviceOf(CY).doors, KEY))]).toEqual([BO.signing.publicKey]);
    const entered: string[] = [];
    const manifest = {
      newest: async () => [],
      enter: async (_a: string, e: readonly ManifestEntry[]) => {
        entered.push(...e.map((x) => x.id));
      }
    };
    const leaver = recordsEnteredFor(manifest, ACC, BO.signing.secret, () => onDevice.ownRemovalApprovedHere(bo, KEY));
    /* RED WHEN: an entry is entered from the leaving seat's device after its removal is approved. */
    await expect(
      leaver.enter([{ store: 'company', kind: 'spending-policy', id: 'pol_1', version: 2, digest: '02'.repeat(32) }])
    ).rejects.toThrow(FiledNotEntered);
    expect(entered).toEqual([]);
    const stayer = recordsEnteredFor(manifest, ACC, CY.signing.secret, () =>
      onDevice.ownRemovalApprovedHere(co.deviceOf(CY).doors, KEY)
    );
    await stayer.enter([
      { store: 'company', kind: 'spending-policy', id: 'pol_1', version: 2, digest: '02'.repeat(32) }
    ]);
    expect(entered).toEqual(['pol_1']);
  });
});
