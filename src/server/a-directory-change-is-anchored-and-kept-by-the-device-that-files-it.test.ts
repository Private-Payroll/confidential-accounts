/**
 * A signed change to the company's directory is anchored at once by the device that files it, and kept there until it is anchored.
 * Over real HTTP with the company's directory and record tree as the service keeps them.
 */
import { IDBFactory } from 'fake-indexeddb';
import { anchoredOnTheWayIn, directoryChangeFiledHere } from 'vaults-web-shared/anchored-on-the-way-in.js';
import { type AnchorDoors } from 'vaults-web-shared/records-anchored-here.js';
import { manifestServiceOf, serviceSource, treeServiceOf } from 'vaults-web-shared/records-source.js';
import { treeKeptHere, treeKeptInMemory } from 'vaults-web-shared/tree-kept-here.js';
import { beforeAll, describe, expect, it } from 'vitest';

import { keyCheckOf, sealedPrevious, sealedSeed, wrapsFor } from '../core/company-key.js';
import { type Hex, newSymmetricKey, randomBytes, sign, toHex } from '../core/crypto.js';
import {
  directoryChangeMessage,
  type DirectoryFiling,
  type QuorumChange,
  type RotateChange
} from '../midnight/seat-directory.js';
import { anchorCallOf } from '../testing/an-anchor-call-as-a-test-chain-reads-it.js';
import { type AnchorDoorsBare, throughAView } from '../testing/anchor-doors-through-a-view.js';
import { bodyField } from '../testing/answer-body.js';
import { anchorFunctions, anchorSentInATest } from '../testing/record-tree-double.js';
import { foundingRecordsOver } from '../testing/writes-over-a-send.js';
import {
  acmeChain,
  acmeDirectory,
  acmeDirectoryWithItsFold,
  aCompanyOfTwoSeats,
  ADA,
  ADDRESS,
  apiAs,
  BO,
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
const doorsOf = (s: Seat, kept = treeKeptInMemory(), file?: AnchorDoors['fileDirectory']): AnchorDoorsBare => ({
  accountId: CO,
  changes: kept.changes,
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
    sendProven: async (_c, tx) => {
      const { previous, batch, held, tag } = anchorCallOf(tx);
      acmeChain.move(previous, batch, held, tag);
    },
    sealedProposals: (c) => readCompany((r) => r.listProposals(), c),
    foundingRecords: foundingRecordsOver(apiAs(s.person), CO)
  },
  builder: { ...anchorFunctions, anchor: anchorSentInATest }
});

/** A quorum's change before it is signed. */
type UnsignedQuorum = Omit<QuorumChange, 'signatures'>;
/** `change` signed by `by`'s filing keys for the directory's next version, as a quorum signs it. */
const signedNext = async (
  change: UnsignedQuorum,
  by: readonly Seat[]
): Promise<{ change: QuorumChange; version: number }> => {
  const version = (await readCompany((r) => r.directoryFilingsOf())).length + 1;
  const unsigned: QuorumChange = { ...change, signatures: [] };
  const message = directoryChangeMessage(CO, version, unsigned);
  return {
    version,
    change: {
      ...unsigned,
      signatures: by.map((s) => ({
        publicKey: s.statement.signingKey as Hex,
        signature: sign(message, s.signingSecret)
      }))
    }
  };
};
const anchoredVersions = async () => [...(await acmeDirectory()).records.directory.keys()];
const retiredOf = async (s: Seat) => (await acmeDirectory()).dir.seats.find((x) => x.seat === s.seat)?.retired;
/** `s`'s retirement, keeping nothing it filed: each case retires a seat of its own. */
const retiring = (s: Seat) => ({ kind: 'retire', seat: s.seat, filedUpTo: {}, threshold: 1 }) as const;

describe('A SIGNED CHANGE FILED FROM A DEVICE', () => {
  it('IS ANCHORED AT ONCE BY THAT DEVICE, AND KEPT THERE UNTIL A VERSION CARRYING IT IS ANCHORED', async () => {
    const kept = treeKeptInMemory();
    const { change, version } = await signedNext(retiring(CY), [ADA]);
    const filed = await directoryChangeFiledHere(throughAView(doorsOf(ADA, kept)), change, version);
    /* RED WHEN: a change filed waits for a later anchor, so a change of who holds the account can lose it first. */
    expect(filed.anchor).toMatchObject({ anchored: expect.any(Number) });
    expect(await anchoredVersions()).toContain(version);
    expect(await retiredOf(CY)).toEqual({});
    /* Kept until a way in sees a version carrying it anchored; then let go of. RED WHEN: it is kept and filed again for ever. */
    expect((await kept.changes.all(CO)).map((k) => k.signedAt)).toEqual([version]);
    expect(await anchoredOnTheWayIn(throughAView(doorsOf(ADA, kept)))).not.toHaveProperty('filedAgain');
    expect(await kept.changes.all(CO)).toEqual([]);
  });

  it('A CHANGE THE SERVICE DROPS IS FILED AGAIN FROM WHAT THE DEVICE KEPT, WITHOUT BEING SIGNED AGAIN, AND ANCHORED', async () => {
    const kept = treeKeptInMemory();
    const { change, version } = await signedNext(retiring(DEE), [ADA]);
    /* The service answers the filing and keeps nothing of it. */
    const dropped = await directoryChangeFiledHere(
      throughAView(doorsOf(ADA, kept, async () => undefined)),
      change,
      version
    );
    expect(dropped.version).toBe(version);
    expect((await readCompany((r) => r.directoryFilingsOf())).length).toBe(version - 1);
    expect(await retiredOf(DEE)).toBeNull();
    /* RED WHEN: the device keeps nothing before it files, so a change the service drops is lost and its seats must sign it again. */
    expect(await anchoredOnTheWayIn(throughAView(doorsOf(ADA, kept)))).toMatchObject({
      filedAgain: 'directory-changes',
      anchored: expect.any(Number)
    });
    expect((await readCompany((r) => r.directoryFilingsOf()))[version - 1]).toEqual({ company: CO, version, change });
    expect(await anchoredVersions()).toContain(version);
    expect(await retiredOf(DEE)).toEqual({});
  });

  it('AN ANCHOR REFUSED AFTER THE FILING IS SAID, NOT THROWN, AND THE CHANGE STAYS KEPT UNTIL A LATER WAY IN ANCHORS IT', async () => {
    const kept = treeKeptInMemory();
    const { change, version } = await signedNext(retiring(FAY), [ADA]);
    /* This device's anchors are not sent: the chain answers nothing to them. */
    const working = doorsOf(ADA, kept);
    const refusing: AnchorDoorsBare = {
      ...working,
      service: {
        ...working.service,
        sendProven: async () => {
          throw new Error('the node is down');
        }
      }
    };
    const filed = await directoryChangeFiledHere(throughAView(refusing), change, version);
    /* RED WHEN: an anchor refused after the change was filed is thrown, so a filing that landed reads as failed. */
    expect(filed).toMatchObject({
      version,
      anchor: { notAnchored: expect.stringMatching(/the anchor was not sent/u) }
    });
    expect((await readCompany((r) => r.directoryFilingsOf()))[version - 1]).toEqual({ company: CO, version, change });
    expect(await anchoredVersions()).not.toContain(version);
    /* RED WHEN: a change filed and not anchored is let go of, so a later loss of it cannot be filed again. */
    expect(await anchoredOnTheWayIn(throughAView(refusing))).toHaveProperty('notAnchored');
    expect((await kept.changes.all(CO)).map((k) => k.signedAt)).toEqual([version]);
    expect(await anchoredOnTheWayIn(throughAView(working))).toMatchObject({ anchored: expect.any(Number) });
    expect(await anchoredVersions()).toContain(version);
    await anchoredOnTheWayIn(throughAView(working));
    expect(await kept.changes.all(CO)).toEqual([]);
  });

  it('A CHANGE THE SERVICE DROPS, FILED AGAIN ON A WAY IN WHOSE ANCHOR IS REFUSED, IS SAID AND STAYS KEPT FOR THE NEXT', async () => {
    const kept = treeKeptInMemory();
    const { change, version } = await signedNext(retiring(GUS), [ADA]);
    await directoryChangeFiledHere(throughAView(doorsOf(ADA, kept, async () => undefined)), change, version);
    const working = doorsOf(ADA, kept);
    const refusing: AnchorDoorsBare = {
      ...working,
      service: {
        ...working.service,
        sendProven: async () => {
          throw new Error('the node is down');
        }
      }
    };
    /* RED WHEN: a change filed again and then refused its anchor is thrown, or let go of with nothing anchored. */
    expect(await anchoredOnTheWayIn(throughAView(refusing))).toMatchObject({
      filedAgain: 'directory-changes',
      notAnchored: expect.stringMatching(/the anchor was not sent/u)
    });
    expect((await kept.changes.all(CO)).map((k) => k.signedAt)).toEqual([version]);
    expect(await anchoredOnTheWayIn(throughAView(working))).toMatchObject({ anchored: expect.any(Number) });
    expect(await retiredOf(GUS)).toEqual({});
  });

  it('A CHANGE SIGNED FOR A VERSION THE DIRECTORY HAS MOVED PAST IS NOT FILED OR KEPT', async () => {
    const kept = treeKeptInMemory();
    const { change, version } = await signedNext(retiring(BO), [ADA]);
    /* RED WHEN: a change is filed or kept under signatures that bind another version than the next. */
    await expect(directoryChangeFiledHere(throughAView(doorsOf(ADA, kept)), change, version - 1)).rejects.toThrow(
      /have it signed again/iu
    );
    expect(await kept.changes.all(CO)).toEqual([]);
    expect((await readCompany((r) => r.directoryFilingsOf())).length).toBe(version - 1);
  });
});

/** A change of the company's key, signed by Ada's filing key for the directory's next version. */
const rotationNext = async (): Promise<{ change: RotateChange; version: number }> => {
  const version = (await readCompany((r) => r.directoryFilingsOf())).length + 1;
  const key = newSymmetricKey();
  const filer = ADA.statement.signingKey as Hex;
  /* The message leaves the signatures out, so this one signature, empty, is never signed over. */
  const unsigned: RotateChange = {
    kind: 'rotate',
    epoch: 1,
    keyCheck: keyCheckOf(CO, 1, key),
    after: 1,
    wraps: wrapsFor(
      key,
      [ADA, BO].map((s) => ({ seat: s.seat, wrappingKey: s.statement.wrappingKey as Hex }))
    ),
    previous: sealedPrevious(key, newSymmetricKey()),
    seed: { epoch: 1, sealed: sealedSeed(key, toHex(randomBytes(32))) },
    waiting: [],
    signatures: [{ publicKey: filer, signature: '' }]
  };
  const message = directoryChangeMessage(CO, version, unsigned);
  return {
    version,
    change: {
      ...unsigned,
      signatures: [{ publicKey: filer, signature: sign(message, ADA.signingSecret) }]
    }
  };
};

describe("A CHANGE OF THE COMPANY'S KEY IS NEVER KEPT ON THE DEVICE OR FILED AGAIN FROM IT", () => {
  it('a change of key filed from a device is not kept, even when the service drops it', async () => {
    const kept = treeKeptInMemory();
    const { change, version } = await rotationNext();
    await directoryChangeFiledHere(throughAView(doorsOf(ADA, kept, async () => undefined)), change, version);
    /* RED WHEN: a change of key is kept before it is filed, so a lost one is filed again under its old signatures. */
    expect(await kept.changes.all(CO)).toEqual([]);
    expect((await readCompany((r) => r.directoryFilingsOf())).length).toBe(version - 1);
  });

  it("a change of key a device's store hands back is never filed again on the way in", async () => {
    const kept = treeKeptInMemory();
    const { change, version } = await rotationNext();
    /* A store that holds one anyway, at the directory's next version. */
    await kept.changes.keep(CO, { signedAt: version, change });
    const filed: DirectoryFiling[] = [];
    await anchoredOnTheWayIn(
      throughAView(
        doorsOf(ADA, kept, async (f) => {
          filed.push(f);
        })
      )
    );
    /* RED WHEN: a change of key kept on the device is offered to be filed again on the way in. */
    expect(filed.filter((f) => f.change.kind === 'rotate')).toEqual([]);
  });

  it("a change of key written in the browser's own database is never read back as one to file again", async () => {
    const db = new IDBFactory();
    const { change, version } = await rotationNext();
    const retirement = await signedNext(retiring(BO), [ADA]);
    await treeKeptHere(db).changes.keep(CO, { signedAt: version, change });
    await treeKeptHere(db).changes.keep(CO, { signedAt: version + 1, change: retirement.change });
    /* RED WHEN: a change of key is read back from the database as a change to file again. */
    expect((await treeKeptHere(db).changes.all(CO)).map((k) => [k.signedAt, k.change.kind])).toEqual([
      [version + 1, 'retire']
    ]);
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
