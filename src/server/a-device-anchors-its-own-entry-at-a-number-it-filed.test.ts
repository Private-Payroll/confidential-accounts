/* Two entries for one number of a record, in the order a service chooses: the entry this device filed is the one it
   anchors, and another's bytes are never anchored at a number it filed itself. */
import { type Hex, signingPublicKeyOf } from 'vaults-core/core/crypto.js';
import { isManifestEntry } from 'vaults-core/core/filings-checked.js';
import { signProposalFiling } from 'vaults-core/core/proposal-filing.js';
import {
  type ManifestEntry,
  type ManifestEntryBody,
  proposalEntry,
  signManifestEntry
} from 'vaults-core/midnight/record-manifest.js';
import { displacedToTell } from 'vaults-web-shared/own-number-taken-here.js';
import { letGoOfEntered, recordsEnteredFor, type TreeService } from 'vaults-web-shared/record-entered-here.js';
import { type AnchorDoors, anchorTheRecordsHere } from 'vaults-web-shared/records-anchored-here.js';
import { manifestServiceOf, serviceSource, treeServiceOf } from 'vaults-web-shared/records-source.js';
import { type AnchorDoorsBare, throughAView } from 'vaults-web-shared/testing/anchor-doors-through-a-view.js';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  aCompanyOfTwoSeats,
  ADA,
  apiAs,
  aRecordFiledBy,
  BO,
  CO,
  keptNow,
  type Seat,
  seatBoAs
} from './a-company-of-two-seats.test-support.js';
import {
  doorsOf,
  heldNow,
  log,
  newestOf,
  onTheNextSend,
  sendsFail
} from './the-records-are-anchored-from-a-device.test-support.js';

/* Bo is an admin here, so that either seat may file any record these cases name. */
seatBoAs('admin');
aCompanyOfTwoSeats();

beforeEach(() => {
  log.length = 0;
  onTheNextSend(null);
  sendsFail(null);
  letGoOfEntered(CO, () => true);
  displacedToTell(CO);
});

const sentCalls = () => log.filter((l) => l.endsWith('sent'));

/** An entry of other bytes at `e`'s number, signed by `s`: an older act's filing the service kept back, or another seat's. */
const otherAt = (e: ManifestEntryBody, s: Seat, digest = 'b7'.repeat(32), version = e.version): ManifestEntry =>
  signManifestEntry(CO, { ...e, version, digest }, s.signingSecret as Hex);

/** Ada's tree, whose service lists what waits as `listed` says. */
const listing = (listed: (given: readonly unknown[]) => readonly unknown[]): TreeService => {
  const all = treeServiceOf(serviceSource(apiAs('ada'), CO));
  return {
    ...all,
    pending: async (c, root) => {
      const given = await all.pending(c, root);
      return given === null ? null : listed(given);
    }
  };
};

const without = (given: readonly unknown[], own: ManifestEntryBody): readonly unknown[] =>
  given.filter((e) => !isManifestEntry(CO, e) || e.id !== own.id);

/** A proposal Ada writes down, kept where the service keeps the company's proposals: the entry naming it. */
const adaWritesDown = async (id: string): Promise<ManifestEntryBody> => {
  const named = Buffer.from(id).toString('hex');
  const filing = signProposalFiling(
    CO,
    {
      id,
      digest: named.padEnd(64, '0'),
      chainId: named.padEnd(64, '1'),
      keyEpoch: 0,
      createdAt: '2026-10-09T11:00:00.000Z',
      sealed: { iv: 'aa', tag: 'bb', body: 'cc' }
    },
    ADA.signingSecret as Hex
  );
  await keptNow.proposal({ ...filing, accountId: CO, status: 'open', approvalCount: 0 });
  return proposalEntry(CO, filing);
};

/** Ada files the next version of `id`, or writes a proposal down, and enters it, as her device does. */
const adaFiles = async (id: string, kind: 'policy' | 'person' | 'proposal'): Promise<ManifestEntryBody> => {
  const entry = kind === 'proposal' ? await adaWritesDown(id) : await aRecordFiledBy(ADA, id, kind);
  await ADA.entered.enter([entry]);
  return entry;
};
const keyOf = (e: ManifestEntryBody) => `${e.store}:${e.kind}:${e.id}`;
const anchored = async (e: ManifestEntryBody) => newestOf(await heldNow(doorsOf(ADA)), keyOf(e));

describe('TWO ENTRIES FOR ONE NUMBER: THE DEVICE ANCHORS THE ONE IT FILED', () => {
  for (const kind of ['policy', 'person', 'proposal'] as const) {
    for (const first of ['other', 'own'] as const) {
      for (const who of [ADA, BO]) {
        it(`a ${kind}, the ${first} entry listed first, the other one signed by ${who.person}`, async () => {
          const own = await adaFiles(`prp_${kind}${first}${who.person}`.replace('proposal', '').padEnd(16, '0'), kind);
          const other = otherAt(own, who);
          const tree = listing((given) => (first === 'other' ? [other, ...given] : [...given, other]));
          await anchorTheRecordsHere(throughAView(doorsOf(ADA, tree)));
          /* RED WHEN: the first entry the service lists for a number is the one anchored, so the service chooses which. */
          expect(await anchored(own)).toEqual({ version: own.version, digest: own.digest });
        });
      }
    }
  }

  it('a read of the device believes its own entry as the one waiting, whichever is listed first', async () => {
    const own = await adaFiles('two_read_here', 'policy');
    const other = otherAt(own, ADA);
    const held = await heldNow(
      doorsOf(
        ADA,
        listing((given) => [other, ...given])
      )
    );
    /* RED WHEN: a read after the filing takes the other entry as the one waiting, and calls the device's own not entered. */
    expect(held.notYetAnchored.filter((e) => e.id === own.id).map((e) => e.digest)).toEqual([own.digest]);
  });

  it('the newest of two entries the device itself filed at one number is the one anchored', async () => {
    const own = await adaFiles('two_own_entries', 'policy');
    const later = otherAt(own, ADA, 'c9'.repeat(32));
    recordsEnteredFor(manifestServiceOf(serviceSource(apiAs('ada'), CO)), CO, ADA.signingSecret as Hex).kept([later]);
    const held = await heldNow(
      doorsOf(
        ADA,
        listing((given) => [...given, later])
      )
    );
    /* RED WHEN: an earlier filing the service kept back until now is taken over the one the person made after it. */
    expect(held.notYetAnchored.filter((e) => e.id === own.id).map((e) => e.digest)).toEqual([later.digest]);
  });

  it("another signer's entry at a number the device filed is never anchored when the service leaves the device's own out", async () => {
    const own = await adaFiles('two_own_left_out', 'policy');
    const other = otherAt(own, BO);
    const tree = listing((given) => [other, ...without(given, own)]);
    log.length = 0;
    /* RED WHEN: the device anchors the other bytes at a number it filed itself. */
    await expect(anchorTheRecordsHere(throughAView(doorsOf(ADA, tree)))).rejects.toThrow(
      /version 1 of company record two_own_left_out/u
    );
    expect(sentCalls()).toEqual([]);
  });

  it('a device told its number was taken anchors again once the other entry is recorded', async () => {
    const theirs = await aRecordFiledBy(BO, 'two_admins_at_once', 'policy');
    await BO.entered.enter([theirs]);
    /* A service that answered both admins as filed keeps one of them; the memory of Ada's page is hers alone. */
    const adasPage = recordsEnteredFor(
      manifestServiceOf(serviceSource(apiAs('ada'), CO)),
      CO,
      ADA.signingSecret as Hex
    );
    adasPage.kept([otherAt(theirs, ADA)]);
    await expect(anchorTheRecordsHere(throughAView(doorsOf(ADA)))).rejects.toThrow(
      /other bytes at version 1 of company record two_admins_at_once/u
    );
    letGoOfEntered(CO, () => true);
    await anchorTheRecordsHere(throughAView(doorsOf(BO)));
    adasPage.kept([otherAt(theirs, ADA)]);
    const next = await adaFiles('two_admins_after', 'policy');
    /* RED WHEN: the number another admin's entry took stops this device from anchoring for as long as its page is open. */
    await anchorTheRecordsHere(throughAView(doorsOf(ADA)));
    expect([await anchored(theirs), await anchored(next)]).toEqual([
      { version: 1, digest: theirs.digest },
      { version: 1, digest: next.digest }
    ]);
  });

  it('a service that says a newer version is named does not make the device forget the number it filed', async () => {
    const own = await adaFiles('two_said_newer', 'policy');
    const other = otherAt(own, ADA);
    const above = otherAt(own, ADA, 'c8'.repeat(32), own.version + 1);
    const tree = listing((given) => [other, above, ...without(given, own)]);
    const doors: AnchorDoorsBare = doorsOf(ADA, tree);
    const saysNewer = {
      ...doors,
      manifest: {
        ...doors.manifest,
        newest: async (company: string, records: Parameters<AnchorDoors['manifest']['newest']>[1]) =>
          (await doors.manifest.newest(company, records)).map((v, i) => (records[i]?.id === own.id ? above.version : v))
      }
    };
    log.length = 0;
    /* RED WHEN: the service's word that its number was superseded lets another entry take that number. */
    await expect(anchorTheRecordsHere(throughAView(saysNewer))).rejects.toThrow(
      /other bytes at version 1 of company record two_said_newer/u
    );
    expect(sentCalls()).toEqual([]);
    /* Listed whole again, and the call refused before it is sent: the device's own is still held to. */
    sendsFail('the network did not answer');
    await expect(anchorTheRecordsHere(throughAView({ ...saysNewer, tree: doorsOf(ADA).tree }))).rejects.toThrow();
    sendsFail(null);
    /* RED WHEN: an entry the service still lists is let go of on its word, so the next anchor takes another at its number. */
    await anchorTheRecordsHere(
      throughAView(
        doorsOf(
          ADA,
          listing((given) => [other, ...given])
        )
      )
    );
    expect(await anchored(own)).toEqual({ version: own.version, digest: own.digest });
  });
});

describe('A FILING ANOTHER TOOK THE PLACE OF IS TOLD, AND AN HONEST ONE NEVER IS', () => {
  const told = () => displacedToTell(CO).map((e) => ({ id: e.id, version: e.version }));
  /** Ada's page filed `e`, as a service that answered her said. */
  const adasPageKept = (e: ManifestEntry) => {
    recordsEnteredFor(manifestServiceOf(serviceSource(apiAs('ada'), CO)), CO, ADA.signingSecret as Hex).kept([e]);
  };

  it('nothing is told of one recorded, with a later one of another seat over it or not', async () => {
    const own = await adaFiles('told_not_honest', 'policy');
    const later = await aRecordFiledBy(BO, own.id, 'policy');
    await BO.entered.enter([later]);
    await anchorTheRecordsHere(throughAView(doorsOf(ADA)));
    await anchorTheRecordsHere(throughAView(doorsOf(ADA)));
    /* RED WHEN: an act whose filing was recorded is told that it was not. */
    expect(told()).toEqual([]);
  });

  it('recorded, with one of the same seat over it that was not made on this page, waiting or recorded', async () => {
    const own = await adaFiles('told_own_above', 'person');
    const above = await aRecordFiledBy(ADA, own.id, 'person');
    await manifestServiceOf(serviceSource(apiAs('ada'), CO)).enter(CO, [
      signManifestEntry(CO, above, ADA.signingSecret as Hex)
    ]);
    await anchorTheRecordsHere(throughAView(doorsOf(ADA)));
    /* RED WHEN: a pay the person gave up is recorded over the one just made, and the act ends as done. */
    expect(told()).toEqual([{ id: own.id, version: 1 }]);
    expect((await anchored(own))?.version).toBe(2);
    adasPageKept(signManifestEntry(CO, own, ADA.signingSecret as Hex));
    await anchorTheRecordsHere(throughAView(doorsOf(ADA)));
    expect(told()).toEqual([{ id: own.id, version: 1 }]);
  });

  it('nothing is told of two versions made one after the other on this page', async () => {
    await adaFiles('told_two_here', 'person');
    await adaFiles('told_two_here', 'person');
    await anchorTheRecordsHere(throughAView(doorsOf(ADA)));
    await adaFiles('told_two_here', 'person');
    await anchorTheRecordsHere(throughAView(doorsOf(ADA)));
    /* RED WHEN: a person who changes a record twice is told the first change was replaced. */
    expect(told()).toEqual([]);
  });

  it('every one left out at once, by a stop for a number taken or for one never listed', async () => {
    const pay = await adaFiles('told_all_person', 'person');
    const setting = await adaFiles('told_all_policy', 'policy');
    const hidden = (given: readonly unknown[]) => without(without(given, pay), setting);
    const ids = [pay.id, setting.id].sort();
    await expect(anchorTheRecordsHere(throughAView(doorsOf(ADA, listing(hidden))))).rejects.toThrow(/keeps leaving/u);
    /* RED WHEN: two changes are left out and the person hears of one, so the other is taken as made. */
    expect(
      told()
        .map((e) => e.id)
        .sort()
    ).toEqual(ids);
    const other = listing((given) => [otherAt(setting, BO), ...hidden(given)]);
    await expect(anchorTheRecordsHere(throughAView(doorsOf(ADA, other)))).rejects.toThrow(/other bytes at version 1/u);
    expect(
      told()
        .map((e) => e.id)
        .sort()
    ).toEqual(ids);
  });

  it('hidden, with an older one listed at the number above it', async () => {
    const own = await adaFiles('told_older_above', 'policy');
    const above = await aRecordFiledBy(ADA, own.id, 'policy');
    await BO.entered.enter([signManifestEntry(CO, above, ADA.signingSecret as Hex)]);
    letGoOfEntered(CO, (e) => e.version === above.version);
    const hiding = listing((given) =>
      given.filter((e) => !isManifestEntry(CO, e) || e.id !== own.id || e.version !== 1)
    );
    await anchorTheRecordsHere(throughAView(doorsOf(ADA, hiding)));
    expect((await anchored(own))?.version).toBe(2);
    /* RED WHEN: an older filing is recorded over the one just made and the act is not told. */
    expect(told()).toEqual([{ id: own.id, version: 1 }]);
  });

  it('another recorded at its number from another device, between the filing and the anchor', async () => {
    const theirs = await aRecordFiledBy(BO, 'told_other_first', 'policy');
    await BO.entered.enter([theirs]);
    letGoOfEntered(CO, () => true);
    await anchorTheRecordsHere(throughAView(doorsOf(BO)));
    adasPageKept(otherAt(theirs, ADA));
    await anchorTheRecordsHere(throughAView(doorsOf(ADA)));
    /* RED WHEN: a filing is let go of because its number is recorded, whoever's bytes hold it. */
    expect(told()).toEqual([{ id: theirs.id, version: 1 }]);
    await anchorTheRecordsHere(throughAView(doorsOf(ADA)));
    expect(told()).toEqual([]);
  });

  it('listed, by a seat that may no longer file it; and the next anchor is not held up by it', async () => {
    const own = await adaFiles('told_seat_may_not', 'policy');
    const leaving = {
      ...doorsOf(ADA),
      leaving: async () => ({
        boundaries: new Map([[signingPublicKeyOf(ADA.signingSecret as Hex).toLowerCase(), {}]]),
        unchecked: new Set<string>()
      })
    };
    await anchorTheRecordsHere(throughAView(leaving));
    /* RED WHEN: a filing nobody will record is passed over without a word. */
    expect(told()).toEqual([{ id: own.id, version: 1 }]);
    expect(await anchored(own)).toBeUndefined();
  });

  it('left out: the stop is told, asks for no reload, and the change made again is recorded', async () => {
    const theirs = await aRecordFiledBy(BO, 'told_made_again', 'policy');
    await BO.entered.enter([theirs]);
    letGoOfEntered(CO, () => true);
    adasPageKept(otherAt(theirs, ADA));
    const stopped = await anchorTheRecordsHere(throughAView(doorsOf(ADA))).then(
      () => '',
      (e: unknown) => String(e)
    );
    /* RED WHEN: the person is sent to reload, which makes the page forget its own filing. */
    expect(stopped).toMatch(/Do not count on that change: look at what is recorded now, then make it again/u);
    expect(stopped).not.toMatch(/reload/iu);
    expect(told()).toEqual([{ id: theirs.id, version: 1 }]);
    const again = await adaFiles(theirs.id, 'policy');
    await anchorTheRecordsHere(throughAView(doorsOf(ADA)));
    /* RED WHEN: the way out the person is told of is itself stopped by the number taken before it. */
    expect(await anchored(again)).toEqual({ version: 2, digest: again.digest });
    expect(told()).toEqual([]);
  });
});
