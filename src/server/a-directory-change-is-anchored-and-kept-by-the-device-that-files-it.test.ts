/** A change to the company's directory is anchored at once by the device that files it, over real HTTP with the directory
 * and record tree as the service keeps them. */
import { type Hex } from 'vaults-core/core/crypto.js';
import { type RetireChange } from 'vaults-core/midnight/seat-directory.js';
import { bodyField } from 'vaults-core/testing/answer-body.js';
import { anchoredOnTheWayIn, directoryChangeFiledHere } from 'vaults-web-shared/anchored-on-the-way-in.js';
import { type AnchorDoors } from 'vaults-web-shared/records-anchored-here.js';
import { manifestServiceOf, serviceSource, treeServiceOf } from 'vaults-web-shared/records-source.js';
import { type AnchorDoorsBare, throughAView } from 'vaults-web-shared/testing/anchor-doors-through-a-view.js';
import { anchorFunctions, anchorSentInATest } from 'vaults-web-shared/testing/record-tree-double.js';
import { theWalletSends } from 'vaults-web-shared/testing/the-persons-wallet-sends.js';
import { foundingRecordsOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { beforeAll, describe, expect, it } from 'vitest';

import { anchorCallOf } from '../testing/an-anchor-call-as-a-test-chain-reads-it.js';
import {
  acmeChain,
  acmeDirectory,
  acmeDirectoryWithItsFold,
  aCompanyOfTwoSeats,
  ADA,
  ADDRESS,
  apiAs,
  BO,
  carriedOnTheChain,
  chains,
  CO,
  keptNow,
  LABEL,
  readCompany,
  type Seat,
  seatOf,
  sendAs
} from './a-company-of-two-seats.test-support.js';

aCompanyOfTwoSeats();

/* Four more seats Ada's seat invited, each entered and held by the account, so each case below retires a seat of its own. */
const moreSeat = (person: string, n: number): Seat => seatOf(person, n, LABEL, ADDRESS, CO, ADA);
const [CY, DEE, FAY, GUS] = [moreSeat('cy', 3), moreSeat('dee', 4), moreSeat('fay', 5), moreSeat('gus', 6)];
beforeAll(async () => {
  const more = [CY, DEE, FAY, GUS];
  const account = (await readCompany((r) => r.getAccount()))!;
  await keptNow.account({ ...account, memberUserIds: [...account.memberUserIds, ...more.map((s) => s.person)] });
  const held = chains.get(CO)!;
  chains.set(CO, {
    ...held,
    seats: {
      ...held.seats,
      committee: [...held.seats.committee, ...more.map((s) => s.committeeKey)],
      seats: [...held.seats.seats, ...more.map((s) => s.seat)]
    }
  });
  for (const s of more) {
    const version = (await readCompany((r) => r.directoryFilingsOf())).length + 1;
    const r = await sendAs(s.person)(`/api/accounts/${CO}/directory/${version}`, {
      method: 'POST',
      body: JSON.stringify({ company: CO, version, change: { kind: 'claim', entry: s.entry } })
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  }
});

/** A seat's device anchoring, filing through `file` - the service as it is, unless a test says otherwise. */
const doorsOf = (s: Seat, file?: AnchorDoors['fileDirectory']): AnchorDoorsBare => ({
  accountId: CO,
  material: {
    signingSecret: s.signingSecret as Hex,
    blinding: '22'.repeat(32) as Hex,
    scope: '33'.repeat(32) as Hex
  },
  manifest: manifestServiceOf(serviceSource(apiAs(s.person), CO)),
  tree: treeServiceOf(serviceSource(apiAs(s.person), CO)),
  directory: () => acmeDirectoryWithItsFold(),
  directoryFilings: () => readCompany((r) => r.directoryFilingsOf()),
  fileDirectory:
    file ??
    (async (filing) => {
      const r = await sendAs(s.person)(`/api/accounts/${CO}/directory/${filing.version}`, {
        method: 'POST',
        body: JSON.stringify(filing)
      });
      if (r.status !== 201) throw new Error(JSON.stringify(r.body));
    }),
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

/** `change` for the directory's next version, its seat's removal carried by the chain. */
const carriedNext = async (change: RetireChange): Promise<{ change: RetireChange; version: number }> => ({
  version: (await readCompany((r) => r.directoryFilingsOf())).length + 1,
  change: carriedOnTheChain(CO, change)
});
const anchoredVersions = async () => [...(await acmeDirectory()).records.directory.keys()];
const retiredOf = async (s: Seat) => (await acmeDirectory()).dir.seats.find((x) => x.seat === s.seat)?.retired;
/** `s`'s retirement, keeping nothing it filed: each case retires a seat of its own. */
const retiring = (s: Seat): RetireChange => ({
  kind: 'retire',
  seat: s.seat,
  threshold: 1
});

describe('A SIGNED CHANGE FILED FROM A DEVICE', () => {
  it('IS ANCHORED AT ONCE BY THAT DEVICE', async () => {
    const { change, version } = await carriedNext(retiring(CY));
    const filed = await directoryChangeFiledHere(throughAView(doorsOf(ADA)), change, version);
    /* RED WHEN: a change filed waits for a later anchor, so a change of who holds the account can lose it first. */
    expect(filed.anchor).toMatchObject({ anchored: expect.any(Number) });
    expect(await anchoredVersions()).toContain(version);
    expect(await retiredOf(CY)).toBe(true);
  });

  it('AN ANCHOR REFUSED AFTER THE FILING IS SAID, NOT THROWN, AND A LATER WAY IN ANCHORS IT', async () => {
    const { change, version } = await carriedNext(retiring(FAY));
    /* This device's anchors are not sent: the chain answers nothing to them. */
    const working = doorsOf(ADA);
    const refusing: AnchorDoorsBare = {
      ...working,
      service: {
        ...working.service
      },
      handOver: theWalletSends(async () => {
        throw new Error('the node is down');
      })
    };
    const filed = await directoryChangeFiledHere(throughAView(refusing), change, version);
    /* RED WHEN: an anchor refused after the change was filed is thrown, so a filing that landed reads as failed. */
    expect(filed).toMatchObject({
      version,
      anchor: { notAnchored: expect.stringMatching(/the anchor was not sent/u) }
    });
    expect((await readCompany((r) => r.directoryFilingsOf()))[version - 1]).toEqual({ company: CO, version, change });
    expect(await anchoredVersions()).not.toContain(version);
    /* RED WHEN: a way in whose anchor is refused throws, or a later one leaves the filed version unanchored. */
    expect(await anchoredOnTheWayIn(throughAView(refusing))).toHaveProperty('notAnchored');
    expect(await anchoredOnTheWayIn(throughAView(working))).toMatchObject({ anchored: expect.any(Number) });
    expect(await anchoredVersions()).toContain(version);
  });

  it('A CHANGE FOR A VERSION THE DIRECTORY HAS MOVED PAST IS NOT FILED', async () => {
    const { change, version } = await carriedNext(retiring(BO));
    /* RED WHEN: a change is filed as another version than the next. */
    await expect(directoryChangeFiledHere(throughAView(doorsOf(ADA)), change, version - 1)).rejects.toThrow(
      /have it signed again/iu
    );
    expect((await readCompany((r) => r.directoryFilingsOf())).length).toBe(version - 1);
  });
});

describe('WHO THE SUPER ADMINS ARE IS NEVER FILED IN THE DIRECTORY', () => {
  it('a record naming seats beside the keys of a new committee is refused by the service and stored nowhere', async () => {
    const before = (await readCompany((r) => r.directoryFilingsOf())).length;
    const version = before + 1;
    const record = {
      company: CO,
      version,
      change: {
        kind: 'super-admins',
        given: [ADA.seat],
        taken: [BO.seat],
        committee: [ADA.committeeKey],
        threshold: 1,
        contracts: [{ address: ADDRESS as string, counter: '0' }],
        signatures: []
      }
    };
    const r = await sendAs('ada')(`/api/accounts/${CO}/directory/${version}`, {
      method: 'POST',
      body: JSON.stringify(record)
    });
    /* RED WHEN: the service keeps a record that puts a seat beside a committee key, or any record of who the super admins are. */
    expect([r.status, bodyField(r.body, 'refused')]).toEqual([422, 'not-a-change']);
    expect((await readCompany((reads) => reads.directoryFilingsOf())).length).toBe(before);
  });
});
