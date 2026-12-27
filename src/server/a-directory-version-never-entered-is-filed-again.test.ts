/** A directory version filed and never entered is passed over by the next anchored header, so its change is applied nowhere;
 * the seat's own device files its entry again as a new version the next time it enters, anchored like any other. */
import { type Hex } from 'vaults-core/core/crypto.js';
import { type DirectoryFiling, type RetireChange } from 'vaults-core/midnight/seat-directory.js';
import { anchoredOnTheWayIn } from 'vaults-web-shared/anchored-on-the-way-in.js';
import { anchorTheRecordsHere } from 'vaults-web-shared/records-anchored-here.js';
import { manifestServiceOf, serviceSource, treeServiceOf } from 'vaults-web-shared/records-source.js';
import { type AnchorDoorsBare, throughAView } from 'vaults-web-shared/testing/anchor-doors-through-a-view.js';
import { anchorFunctions, anchorSentInATest } from 'vaults-web-shared/testing/record-tree-double.js';
import { theWalletSends } from 'vaults-web-shared/testing/the-persons-wallet-sends.js';
import { foundingRecordsOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { passedOverSaid } from 'vaults-web-shared/vault-page-doors.js';
import { describe, expect, it } from 'vitest';

import { anchorCallOf } from '../testing/an-anchor-call-as-a-test-chain-reads-it.js';
import {
  acmeChain,
  acmeDirectory,
  acmeDirectoryWithItsFold,
  aCompanyOfTwoSeats,
  ADA,
  ADDRESS,
  apiAs,
  aRecordFiledBy,
  BO,
  carriedOnTheChain,
  chains,
  CO,
  headersHeld,
  keptNow,
  LABEL,
  readCompany,
  type Seat,
  seatOf,
  sendAs
} from './a-company-of-two-seats.test-support.js';

aCompanyOfTwoSeats();

/** A seat's device anchoring, the service handing it the directory's filings as `filings` makes them. */
const doorsOf = (
  s: Seat,
  filings: (all: readonly DirectoryFiling[]) => readonly DirectoryFiling[] = (all) => all
): AnchorDoorsBare => ({
  accountId: CO,
  material: {
    signingSecret: s.signingSecret as Hex,
    blinding: '22'.repeat(32) as Hex,
    scope: '33'.repeat(32) as Hex
  },
  manifest: manifestServiceOf(serviceSource(apiAs(s.person), CO)),
  tree: treeServiceOf(serviceSource(apiAs(s.person), CO)),
  directory: () => acmeDirectoryWithItsFold(),
  directoryFilings: async () => filings(await readCompany((r) => r.directoryFilingsOf())),
  fileDirectory: async (filing) => {
    const r = await sendAs(s.person)(`/api/accounts/${CO}/directory/${filing.version}`, {
      method: 'POST',
      body: JSON.stringify(filing)
    });
    if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  },
  onChain: acmeChain.onChain,
  service: {
    callState: async () => ({ account: ADDRESS, accountState: acmeChain.head(), parameters: '', blockHash: 'b' }),
    sealedProposals: (c) => readCompany((r) => r.listProposals(), c),
    foundingRecords: foundingRecordsOver(apiAs(s.person), CO)
  },
  handOver: theWalletSends(async (tx) => {
    const { previous, batch, held, tag } = anchorCallOf(tx);
    acmeChain.move(previous, batch, held, tag);
  }),
  builder: { ...anchorFunctions, anchor: anchorSentInATest }
});

/** `seat` retired, as the directory's next version once the chain carried its removal. */
const retiredBy = async (seat: Seat): Promise<number> => {
  const version = (await readCompany((r) => r.directoryFilingsOf())).length + 1;
  const change: RetireChange = {
    kind: 'retire',
    seat: seat.seat,
    threshold: 1
  };
  const filing: DirectoryFiling = { company: CO, version, change: carriedOnTheChain(CO, change) };
  const r = await sendAs('ada')(`/api/accounts/${CO}/directory/${version}`, {
    method: 'POST',
    body: JSON.stringify(filing)
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return version;
};
/** Another entry for Ada's seat under a new filing key: a version the service keeps and every device passes over, resting on nothing. */
const adaAgain = async (): Promise<number> => {
  const version = (await readCompany((r) => r.directoryFilingsOf())).length + 1;
  const r = await sendAs('ada')(`/api/accounts/${CO}/directory/${version}`, {
    method: 'POST',
    body: JSON.stringify({ company: CO, version, change: { kind: 'claim', entry: seatOf('ada', 1).entry } })
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return version;
};
/** A seat Ada's seat invited, entered now and held by the account from now on. */
const seatedNow = async (person: string, n: number): Promise<Seat> => {
  const s = seatOf(person, n, LABEL, ADDRESS, CO, ADA);
  const account = (await readCompany((r) => r.getAccount()))!;
  await keptNow.account({ ...account, memberUserIds: [...account.memberUserIds, person] });
  const held = chains.get(CO)!;
  chains.set(CO, {
    ...held,
    seats: { ...held.seats, committee: [...held.seats.committee, s.committeeKey], seats: [...held.seats.seats, s.seat] }
  });
  const version = (await readCompany((r) => r.directoryFilingsOf())).length + 1;
  const r = await sendAs(person)(`/api/accounts/${CO}/directory/${version}`, {
    method: 'POST',
    body: JSON.stringify({ company: CO, version, change: { kind: 'claim', entry: s.entry } })
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return s;
};

describe('A DIRECTORY VERSION NEVER ENTERED', () => {
  it('IS ANCHORED PAST AND NOT APPLIED: THE DIRECTORY DISAGREES WITH THE CHAIN AND SAYS THE WAY PAST IT', async () => {
    const gus = await seatedNow('gus', 4);
    await retiredBy(gus);
    const five = await adaAgain();
    /* Ada's device is handed every filing but Bo's entry and Gus's retirement, so it witnesses versions 1, 3 and 5, and anchors past 2 and 4. */
    await anchorTheRecordsHere(
      throughAView(doorsOf(ADA, (all) => all.filter((f) => f.version !== 2 && f.version !== 4)))
    );
    const here = await acmeDirectory();
    expect([...here.records.directory.keys()].sort()).toEqual([1, 3, five]);
    /* RED WHEN: a directory version the anchor passed over is applied - an entry nothing anchored believed. */
    expect(here.dir.seats.map((x) => x.seat)).not.toContain(BO.seat);
    expect(here.dir.seats.find((x) => x.seat === ADA.seat)?.retired).toBeNull();
    /* The chain holds Bo's seat, and the directory holds no entry for it: said, with the way past it. */
    expect(here.holders.seats).toContain(BO.seat);
    /* RED WHEN: the versions passed over are left unsaid, or said without the way past them. */
    expect(here.passedOver?.map((f) => f.version)).toEqual([2, 4]);
    expect(passedOverSaid(here)).toMatch(
      /passed over versions 2, 4 of its directory .* the seat whose entry version 2 holds files it again in its next action in its wallet; the retirement version 4 holds is filed again when a signer who stays finishes that removal again in their wallet/u
    );
  });

  it("IS FILED AGAIN AS A NEW VERSION BY ITS OWN SEAT'S DEVICE ON THE WAY IN, AND ANCHORED, SO ITS SEAT IS BELIEVED", async () => {
    const before = (await readCompany((r) => r.directoryFilingsOf())).length;
    /* RED WHEN: the seat's device does not file its own passed-over entry again, or the service refuses it as a seat taken. */
    /* RED WHEN: the entry filed again waits for a later anchor, so a change of who holds the account can lose it first. */
    expect(await anchoredOnTheWayIn(throughAView(doorsOf(BO)))).toMatchObject({ filedAgain: 'own-entry', anchored: 1 });
    const again = await readCompany((r) => r.directoryFilingsOf());
    expect(again.length).toBe(before + 1);
    expect(again.at(-1)!.change).toEqual(again[1]!.change);
    /* Anchored by the next anchor, like any other version. */
    await anchorTheRecordsHere(throughAView(doorsOf(ADA)));
    const here = await acmeDirectory();
    /* RED WHEN: the entry filed again is never anchored, so the seat stays unbelieved for good. */
    expect(here.dir.seats.map((x) => x.seat)).toContain(BO.seat);
    /* RED WHEN: a second way in files the entry again, or files the passed-over retirement again on its own. */
    expect(await anchoredOnTheWayIn(throughAView(doorsOf(BO)))).not.toHaveProperty('filedAgain');
  });
});

describe('A HEADER FILED AGAIN IS JUDGED BY WHO ITS SEAT WAS WHEN IT WAS SIGNED', () => {
  it('A HEADER FAY ANCHORED WHILE SEATED IS KEPT WHEN ADA HANDS IT IN AFTER FAY IS RETIRED', async () => {
    const FAY = await seatedNow('fay', 5);
    await anchorTheRecordsHere(throughAView(doorsOf(ADA)));
    await aRecordFiledBy(FAY, 'pol_then_k1').then((e) => FAY.entered.enter([e]));
    await anchorTheRecordsHere(throughAView(doorsOf(FAY)));
    const hers = (await headersHeld(CO)).at(-1)!;
    expect(hers.anchoredBy.publicKey).toBe(FAY.statement.signingKey);
    await retiredBy(FAY);
    /* RED WHEN: a header filed again is judged by its seat now - a seat retired since could never have its honest header filed again. */
    const r = await sendAs('ada')(`/api/accounts/${CO}/manifest/tree/headers`, {
      method: 'POST',
      body: JSON.stringify({ header: hers })
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  });
});
