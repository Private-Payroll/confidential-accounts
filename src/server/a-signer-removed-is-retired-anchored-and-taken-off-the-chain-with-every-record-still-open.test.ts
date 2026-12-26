/** One signer removed, followed from the signers' own devices to the chain, with every record still open to those who stay. */
import { payoutSeedOfPayKey } from 'vaults-core/core/company-key.js';
import { companyKeyHere } from 'vaults-web-shared/company-key-here.js';
import { rotateTheCompanyKeyHere } from 'vaults-web-shared/company-key-sealed.js';
import { anchorTheRecordsHere } from 'vaults-web-shared/records-anchored-here.js';
import { rosterHere } from 'vaults-web-shared/roster-here.js';
import { seatsLeavingHere } from 'vaults-web-shared/seats-leaving-here.js';
import { removeSignerOnDevice } from 'vaults-web-shared/signer-removed-on-device.js';
import { throughAView } from 'vaults-web-shared/testing/anchor-doors-through-a-view.js';
import { attestedIn, judgeIn } from 'vaults-web-shared/vault-page-doors.js';
import { describe, expect, it } from 'vitest';

import { aRecordFiledBy, keptNow } from './a-company-of-two-seats.test-support.js';
import {
  aCompanyWhoseSignersChange,
  ADA,
  anchorDoorsOf,
  aPolicyFiledBy,
  BO,
  CO,
  companyKeyDoorsOf,
  CY,
  deviceOf,
  directoryOf,
  events,
  everyRowHeld,
  KEY,
  policyReadBy,
  recordsReadBy,
  rosterDoorsOf,
  seatOf,
  seatsOnTheChain,
  sendAs,
  walletOf
} from './a-company-whose-signers-change-on-the-chain.test-support.js';

aCompanyWhoseSignersChange();

/** What a device asks of the company's records: every spending policy, with the directory. */
const EVERY_POLICY = { kinds: [{ store: 'company' as const, kind: 'spending-policy' }] };

/**
 * The directory's next version, filed and not anchored: a second entry for Ada's seat under a new filing key, which
 * the service keeps beside her first and every device passes over. Returns its version.
 */
const aSecondEntryForAdasSeat = async (): Promise<number> => {
  const version = (await keptNow.at(CO).read((r) => r.directoryFilingsOf())).length + 1;
  const filing = { company: CO, version, change: { kind: 'claim', entry: seatOf('ada', 1).entry } };
  const r = await sendAs('ada')(`/api/accounts/${CO}/directory/${version}`, {
    method: 'POST',
    body: JSON.stringify(filing)
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return version;
};

describe("A SIGNER REMOVED FROM THE SIGNERS' OWN DEVICES, TRACED TO THE CHAIN", () => {
  it("CY IS RETIRED IN THE DIRECTORY, ANCHORED, TAKEN OFF THE CHAIN AND LEFT OUT OF THE ROSTER, AND THE POLICY CY FILED STILL OPENS FOR ADA AND BO; BO'S DEVICE THEN CHANGES THE KEY, AND THE SERVICE STORES NONE OF IT IN THE CLEAR", async () => {
    /* Before: Cy files a policy record and anchors it from Cy's own seat. */
    await CY.entered.enter([await aRecordFiledBy(CY, 'pol_filed_by_cy')]);
    expect((await anchorTheRecordsHere(throughAView(anchorDoorsOf(CY)))).anchored).toBeGreaterThan(0);
    /* Then, filed and not anchored when the removal is raised: Cy's spending policy, sealed to all three seats, and a directory version. */
    expect(await aPolicyFiledBy(CY, [ADA, BO, CY])).toBe(1);
    const pending = await aSecondEntryForAdasSeat();
    const before = await directoryOf(BO)(EVERY_POLICY);
    expect(before.records.directory.has(pending)).toBe(false);
    expect(before.records.notYetAnchored.some((e) => e.kind === 'spending-policy')).toBe(true);
    events.length = 0;
    const remove = { viewingKey: KEY, leaf: CY.seat, name: 'cy' };

    /* Ada's device raises the removal in one press: the raise is her approval, and her signature over the retirement goes with it. */
    const raised = await removeSignerOnDevice(deviceOf(ADA), remove).catch((e: unknown) => e);
    /*
     * RED WHEN: the raising device does not anchor the leaver's versions and the directory waiting before it raises, so
     * the removal is refused or its boundary drawn short of them; or the raise is not sealed into the company's records.
     */
    expect(raised).toMatchObject({ state: 'waiting-for-approvals' });
    expect(events).toEqual(['anchored', 'chain propose']);
    const raisedOver = await directoryOf(BO)(EVERY_POLICY);
    expect(raisedOver.records.directory.has(pending)).toBe(true);
    expect(raisedOver.records.notYetAnchored).toEqual([]);
    /* RED WHEN: a removal raised with one approval, short of the seat bar of two, already counts Cy as leaving. */
    expect(await seatsLeavingHere(deviceOf(BO), KEY)).toEqual(new Set());

    /* Bo's device approves it, which reaches the seat bar of two, and carries it out. */
    const carried = await removeSignerOnDevice(deviceOf(BO), remove).catch((e: unknown) => e);
    expect(carried).toMatchObject({ state: 'done' });
    const proposal = (await keptNow.at(CO).read((r) => r.listProposals())).at(-1)!;
    expect(proposal.status).toBe('executed');

    /* RED WHEN: the retirement is filed before the chain takes the leaf off, or is not anchored after it. */
    expect(events).toEqual([
      'anchored',
      'chain propose',
      'chain approve',
      `chain removeSignerAndSetThreshold removing ${CY.seat}`,
      'directory 5 retire',
      'anchored'
    ]);
    /* RED WHEN: the chain call is not relayed, or the chain keeps the leaf. */
    expect(seatsOnTheChain()).toEqual([ADA.seat, BO.seat]);
    /* RED WHEN: a device cannot tell the removed seat from one that still sits, so no record sealed to it is written again. */
    expect(judgeIn(await directoryOf(BO)()).offTheAccount?.([ADA.seat, BO.seat, CY.seat])).toEqual([CY.seat]);
    /* RED WHEN: a seat that is only missing from this device's reading is taken for a removed one. */
    expect(judgeIn(await directoryOf(BO)()).offTheAccount?.(['ab'.repeat(32)])).toEqual([]);

    /* The directory, as each staying device believes it: Cy retired at the seat bar, keeping the policy version Cy filed, with Cy's own statement. */
    const filed = (await keptNow.at(CO).read((r) => r.directoryFilingsOf())).at(-1)!;
    expect(filed.change).toMatchObject({
      kind: 'retire',
      seat: CY.seat,
      threshold: 2,
      statement: { recordsKey: walletOf(CY).recordsKey.recordsKey }
    });
    for (const s of [ADA, BO]) {
      const here = await directoryOf(s)({
        ...EVERY_POLICY,
        records: [{ store: 'company', kind: 'policy', id: 'pol_filed_by_cy' }]
      });
      const cy = here.dir.seats.find((x) => x.seat === CY.seat)!;
      /* RED WHEN: the directory judge does not retire the seat whose removal the chain recorded. */
      expect(cy.retired, s.person).toBe(true);
      /* RED WHEN: the boundary is not worked out at the head the removal was raised over, which anchored the policy. */
      expect(Object.entries(here.records.leaving?.get(cy.signingKey) ?? {}).sort(), s.person).toEqual([
        ['policy:pol_filed_by_cy', 1],
        [expect.stringMatching(/^spending-policy:/u), 1]
      ]);
      expect(here.records.directory.has(5), s.person).toBe(true);
    }

    /* The roster each staying device believes leaves Cy out, so no statement of Cy's is read from it any more. */
    const roster = await rosterHere(rosterDoorsOf(BO));
    /* RED WHEN: the roster goes on believing a seat the anchored directory retired, until the chain no longer holds it. */
    expect(roster.account.signers.map((x) => x.name).sort()).toEqual(['ada', 'bo']);
    expect(roster.refused).toContainEqual(expect.objectContaining({ name: 'cy', why: 'seat-retired' }));
    expect(attestedIn(roster.account).map((a) => a.statement.seat)).not.toContain(CY.seat);
    for (const s of [ADA, BO]) {
      /* RED WHEN: a retired seat is judged by the roster's statements, not by the one its retirement carries, once the roster drops it. */
      expect((await directoryOf(s)()).another.has(CY.seat), s.person).toBe(false);
    }

    /* The company's records, checked from their first header on each staying device: every batch opens, the leaver's policy among them. */
    for (const s of [ADA, BO]) {
      const read = await recordsReadBy(s, EVERY_POLICY);
      /* RED WHEN: a batch anchored before the removal - one by Cy's own seat - is judged by the directory as it stands now. */
      expect(read.records.stopped, s.person).toBeNull();
      expect(
        [...read.records.history.keys()].some((k) => k.startsWith('company:spending-policy:')),
        s.person
      ).toBe(true);
    }

    /* The policy Cy filed still opens for the signers who stay, at the version the chain's commitment is made from. */
    for (const s of [ADA, BO]) {
      /* RED WHEN: a version sealed to a seat retired after it was anchored stops being believed. */
      expect(await policyReadBy(s).catch((e: unknown) => e), s.person).toMatchObject({ state: 'set', version: 1 });
    }

    /* Bo's device changes the company's key once the removal is done, and reads it back. */
    const doors = {
      ...companyKeyDoorsOf(BO),
      accountId: CO,
      material: { signingSecret: BO.signingSecret },
      records: deviceOf(BO).records!,
      leaving: async () => new Set<string>()
    };
    expect(await rotateTheCompanyKeyHere(doors, { leaf: CY.seat })).toMatchObject({ state: 'rotated', epoch: 1 });
    const keys = await companyKeyHere(doors);
    expect(keys.epoch).toBe(1);
    const held = (await everyRowHeld()).toLowerCase();
    /* RED WHEN: the change of the company's key leaves the new key, or the payout seed it carries, readable in what the service stores. */
    expect(held).not.toContain(keys.key.toLowerCase().replace(/^0x/u, ''));
    const rotated = keys.payKey === null ? [] : [keys.payKey];
    expect(rotated).toHaveLength(1);
    for (const k of rotated) for (const v of [k, payoutSeedOfPayKey(k)]) expect(held).not.toContain(v.toLowerCase());
    /* RED WHEN: the company's name is stored in the clear. */
    expect(held).not.toContain('acme');
  }, 170_000);
});
