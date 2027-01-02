/* Where a company's payments are proved, read over Acme's own records: filed by a seat, recorded from its device on the
   test's chain, and read as every device reads it, from a service that lists, keeps back or alters what it likes. */
import type { Hex } from 'vaults-core/core/crypto.js';
import { newSymmetricKey, signingPublicKeyOf, unwrapKey } from 'vaults-core/core/crypto.js';
import { recordsKeypairFrom } from 'vaults-core/midnight/company-nonce-secret.js';
import {
  COMPANY_PROVER_RECORD,
  type CompanyProver,
  ON_THIS_DEVICE,
  type ProverChoice,
  sealCompanyProver
} from 'vaults-core/midnight/company-prover-record.js';
import { openedWithTheCompanyKey } from 'vaults-core/midnight/company-service-record.js';
import { companyRecordEntry, signManifestEntry } from 'vaults-core/midnight/record-manifest.js';
import { type SealedCompanyRecord, signCompanyFiling, toCompanyWire } from 'vaults-core/midnight/sealed-record-wire.js';
import { companyRecordKey } from 'vaults-core/midnight/seat-directory.js';
import { companyProverHere, companyProversBefore } from 'vaults-web-shared/company-prover-here.js';
import type { ServiceReach } from 'vaults-web-shared/company-service-here.js';
import { letGoOfEntered, type TreeService } from 'vaults-web-shared/record-entered-here.js';
import { anchorTheRecordsHere } from 'vaults-web-shared/records-anchored-here.js';
import { recordsHeldHere } from 'vaults-web-shared/records-held-here.js';
import { serviceSource, treeServiceOf } from 'vaults-web-shared/records-source.js';
import { throughAView } from 'vaults-web-shared/testing/anchor-doors-through-a-view.js';
import type { DirectoryHere } from 'vaults-web-shared/vault-page-doors.js';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  acmeChain,
  acmeClock,
  acmeDirectoryWithItsFold,
  aCompanyOfTwoSeats,
  ADA,
  ADDRESS,
  apiAs,
  aRecordFiledBy,
  BO,
  CO,
  LABEL,
  recordsUnder,
  type Seat
} from './a-company-of-two-seats.test-support.js';
import { doorsOf } from './the-records-are-anchored-from-a-device.test-support.js';

/* Ada is an admin and Bo an approver. */
aCompanyOfTwoSeats();

const HOUR = 60 * 60 * 1000;
const COMPANY_KEY = newSymmetricKey();
const READER = recordsKeypairFrom(new Uint8Array(32).fill(9));
const OWN: CompanyProver = { prover: 'own', at: 'https://prover.acme.example' };
const HOSTED: CompanyProver = { prover: 'hosted', id: 'midnight' };
const ADAS_KEY = signingPublicKeyOf(ADA.signingSecret as Hex).toLowerCase();

let now = Date.parse('2026-12-01T09:00:00.000Z');
beforeEach(() => {
  acmeClock.now = () => now;
  letGoOfEntered(CO, () => true);
});

/**
 * How the service answers for the record, how it lists the entries that wait, and how the directory stands. Each is
 * honest unless a case changes it.
 */
interface Lies {
  readonly served?: (all: readonly SealedCompanyRecord[]) => readonly SealedCompanyRecord[];
  readonly tree?: TreeService;
  readonly here?: (here: DirectoryHere) => DirectoryHere;
}
const { kind, id } = COMPANY_PROVER_RECORD;
const kept = async () => (await recordsUnder(CO)).versions(kind, id);

let asked = 0;
/** What Ada's device reads the choice with, over the real records and the real judge. */
const reachWith = (lies: Lies): ServiceReach => {
  const directory: ReturnType<ServiceReach['judges']['directoryHereFor']> = async (what) => {
    const here = await acmeDirectoryWithItsFold(what);
    const doors = { ...doorsOf(ADA, lies.tree), directory: async () => here };
    const { records } = await recordsHeldHere(doors, what ?? {});
    return (lies.here ?? ((x) => x))({ ...here, records });
  };
  /* The label, the account, the keys and the roster are handed on to the directory's read, which here has its own. */
  return {
    accountId: CO,
    records: async () => {
      asked += 1;
      const all = await kept();
      return [{ versions: (lies.served?.(all) ?? all).map(toCompanyWire) }];
    },
    judges: { directoryHereFor: () => directory },
    label: LABEL,
    account: ADDRESS,
    companyKeys: {
      epoch: 0,
      key: COMPANY_KEY,
      newest: 0,
      keyAt: () => COMPANY_KEY,
      payKeys: new Map(),
      payKey: null,
      answered: new Map(),
      notSealing: null,
      sealing: () => ({ key: COMPANY_KEY, epoch: 0 })
    },
    roster: async () => {
      throw new Error('the roster is not read here');
    },
    opener: {
      signerId: ADA.seat,
      keyOf: (w: Parameters<typeof unwrapKey>[0]) => unwrapKey(w, READER.secret),
      companyCopy: openedWithTheCompanyKey(CO, () => COMPANY_KEY)
    }
  };
};
/** The choice as Ada's device reads it. */
const read = (lies: Lies = {}, toFile = false) => companyProverHere(reachWith(lies), { toFile });
/** The services Ada's device says the company used before the choice in force. */
const usedBefore = async (lies: Lies = {}) =>
  companyProversBefore(reachWith(lies), (await read(lies)).inForce?.choice ?? null);

/** Where a payment goes to be proved: the choice in force, and the device where there is none. */
const proverInForce = (p: Awaited<ReturnType<typeof read>>): CompanyProver => p.inForce?.choice ?? ON_THIS_DEVICE;

/** One version as `seat`'s wallet seals and signs it. */
const signed = (version: number, said: ProverChoice, seat: Seat = ADA): SealedCompanyRecord =>
  signCompanyFiling(
    sealCompanyProver({
      company: CO,
      version,
      sealing: { key: COMPANY_KEY, epoch: 0 },
      choice: said,
      signers: [{ id: ADA.seat, wrappingPublicKey: READER.publicKey }]
    }),
    seat.signingSecret as Hex
  );
const digestOf = (rec: SealedCompanyRecord): Hex => companyRecordEntry(rec).digest;

/** Ada chooses: signed now over what stands, kept by the service and entered, and not yet recorded. */
const adaChooses = async (choice: CompanyProver, over?: Hex | null): Promise<SealedCompanyRecord> => {
  const next = (await read({}, true)).next!;
  const rec = signed(next.version, { choice, signedAt: now, over: over === undefined ? next.over : over });
  await (await recordsUnder(CO)).put(rec);
  await ADA.entered.enter([companyRecordEntry(rec)]);
  return rec;
};
const recordedFrom = (seat: Seat, tree?: TreeService) => anchorTheRecordsHere(throughAView(doorsOf(seat, tree)));
/** Payments proved on the device by Ada's recorded choice: where each case starts from. */
const onTheDevice = async (): Promise<SealedCompanyRecord> => {
  const rec = await adaChooses(ON_THIS_DEVICE);
  await recordedFrom(ADA);
  return rec;
};
const listingFirst = (...first: readonly unknown[]): TreeService => {
  const all = treeServiceOf(serviceSource(apiAs('ada'), CO));
  return {
    ...all,
    pending: async (c, root) => {
      const given = await all.pending(c, root);
      return given === null ? null : [...first, ...given];
    }
  };
};

describe('WHERE PAYMENTS ARE PROVED IS ONE ADMIN’S RECORDED CHOICE', () => {
  it('a company that never chose proves on the device, and is asked for nothing more', async () => {
    asked = 0;
    /* RED WHEN: a company that never chose is asked for a record on every read. */
    expect(await read()).toMatchObject({
      inForce: null,
      recorded: null,
      unread: null,
      waiting: null
    });
    expect(await usedBefore()).toEqual({ servedBefore: [], earlierUnread: false });
    expect(asked).toBe(0);
    expect((await read({}, true)).next).toMatchObject({ version: 1, over: null });
  });

  it("one admin's service counts once it is recorded, and not before", async () => {
    const rec = await adaChooses(OWN);
    const before = await read();
    /* RED WHEN: a service is used while its choice only waits, so a service could show one and never record it. */
    expect(proverInForce(before)).toEqual(ON_THIS_DEVICE);
    expect(before.waiting).toEqual({ choice: OWN, seat: ADA.seat, digest: digestOf(rec), until: now + 24 * HOUR });
    await recordedFrom(ADA);
    const after = await read();
    /* RED WHEN: one admin's recorded choice is not enough, or it is not said whose it is. */
    expect(after).toMatchObject({ inForce: { choice: OWN, seat: ADA.seat }, recorded: digestOf(rec), waiting: null });
    expect(after.next).toMatchObject({ version: rec.version + 1, over: digestOf(rec) });
  });

  it('turning a service off is obeyed before it is recorded, and the service is named after it', async () => {
    await adaChooses(ON_THIS_DEVICE);
    /* RED WHEN: a payment goes to a service an admin has already turned off, or what it saw is not said. */
    expect(await read()).toMatchObject({
      inForce: { choice: ON_THIS_DEVICE, seat: ADA.seat },
      waiting: { choice: ON_THIS_DEVICE, until: null }
    });
    expect(await usedBefore()).toEqual({ servedBefore: [OWN], earlierUnread: false });
    await recordedFrom(ADA);
    expect(await read()).toMatchObject({ inForce: { choice: ON_THIS_DEVICE }, waiting: null });
    expect(await usedBefore()).toEqual({ servedBefore: [OWN], earlierUnread: false });
    /* RED WHEN: a past that could not be read is said as a company that used no service. */
    expect(
      await usedBefore({
        served: () => {
          throw new Error('the service answered 503');
        }
      })
    ).toEqual({ servedBefore: [], earlierUnread: true });
  });

  it('a service chosen after another one off that both still wait turns nothing on', async () => {
    await onTheDevice();
    await adaChooses(OWN);
    await recordedFrom(ADA);
    await adaChooses(ON_THIS_DEVICE);
    await adaChooses(HOSTED);
    /* RED WHEN: a service waiting above an unrecorded "off" puts the service before it back. */
    expect(proverInForce(await read())).toEqual(ON_THIS_DEVICE);
    expect((await read()).waiting?.choice).toEqual(HOSTED);
    await recordedFrom(ADA);
    expect(proverInForce(await read())).toEqual(HOSTED);
  });
});

describe('WHAT TURNS NO SERVICE ON', () => {
  it("an approver's choice, and one no seat of the company signed", async () => {
    const off = await onTheDevice();
    for (const seat of [BO, { ...ADA, signingSecret: newSymmetricKey() }]) {
      const rec = signed(off.version + 1, { choice: OWN, signedAt: now, over: digestOf(off) }, seat);
      const entry = signManifestEntry(CO, companyRecordEntry(rec), seat.signingSecret as Hex);
      const lies = { served: (all: readonly SealedCompanyRecord[]) => [...all, rec], tree: listingFirst(entry) };
      await recordedFrom(ADA, lies.tree);
      /* RED WHEN: a filing by a seat whose role files no policy, or by nobody's, is taken as waiting or recorded. */
      expect(await read(lies)).toMatchObject({
        inForce: { choice: ON_THIS_DEVICE },
        waiting: null,
        recorded: digestOf(off)
      });
    }
  });

  it("one recorded by a seat that was no admin's then, whatever let it in", async () => {
    await onTheDevice();
    await adaChooses(OWN);
    await recordedFrom(ADA);
    const asApprover = (seats: DirectoryHere['dir']['seats']) =>
      seats.map((s) => ({ ...s, role: 'approver' as const }));
    const then = await read({
      here: (here) => ({
        ...here,
        at: (...a) => {
          const was = here.at(...a);
          return was === null ? null : { ...was, dir: { ...was.dir, seats: asApprover(was.dir.seats) } };
        }
      })
    });
    /* RED WHEN: a device that began reading later trusts the records' batches for the role of who filed. */
    expect(then).toMatchObject({
      inForce: null,
      unread: expect.stringMatching(/was not filed by a seat that was an admin's/u)
    });
    const since = await read({
      here: (here) => ({ ...here, dir: { ...here.dir, seats: asApprover(here.dir.seats) } })
    });
    /* RED WHEN: an admin whose role changed after choosing undoes the company's setting. */
    expect(since).toMatchObject({ inForce: { choice: OWN }, unread: null });
  });

  /** The company after Ada's seat was taken off the chain, with what she filed up to `version` believed. */
  const withoutAda = (version: number) => (here: DirectoryHere) => ({
    ...here,
    dir: {
      ...here.dir,
      seats: here.dir.seats.map((s) => (s.seat === ADA.seat ? { ...s, retired: true as const } : s))
    },
    holders: { ...here.holders, seats: here.holders.seats.filter((x) => x.toLowerCase() !== ADA.seat.toLowerCase()) },
    records: { ...here.records, leaving: new Map([[ADAS_KEY, { [companyRecordKey(kind, id)]: version }]]) }
  });
  /** The company with its last removal counted in the block at `at`, or that time not read. */
  const removedAt = (at: number | undefined) => (here: DirectoryHere) => {
    const { lastRemoval: _, ...records } = here.records;
    return { ...here, records: at === undefined ? records : { ...records, lastRemoval: at } };
  };

  it('an admin who was removed: no service they chose is used from then on, and it is still said to have been used', async () => {
    const { version } = (await kept()).at(-1)!;
    /* RED WHEN: a removed admin's server goes on proving the company's payments, and is given each vault's new secret. */
    expect(await read({ here: withoutAda(version) })).toMatchObject({
      inForce: null,
      unread: null,
      notUsed: { choice: OWN, why: 'before-a-removal' }
    });
    /* RED WHEN: a filing slipped in after the removal counts. */
    expect(await read({ here: withoutAda(version - 1) })).toMatchObject({ inForce: null, unread: expect.any(String) });
    /* RED WHEN: the list of who may still keep what they were given leaves out the server of who left. */
    const before = await companyProversBefore(reachWith({ here: withoutAda(version) }), null);
    expect(before.servedBefore).toContainEqual(OWN);
  });

  it("the company's own server chosen before somebody else was removed, who may run it, and one chosen after", async () => {
    await onTheDevice();
    await adaChooses(OWN);
    await recordedFrom(ADA);
    const landed = now;
    /* RED WHEN: a server the leaver runs goes on proving because another admin chose it, or one recorded in the removal's own block counts. */
    for (const at of [landed + HOUR, landed])
      expect(await read({ here: removedAt(at) })).toMatchObject({
        inForce: null,
        notUsed: { choice: OWN, why: 'before-a-removal' }
      });
    /* RED WHEN: a choice made after the last removal does not count, so the company could never use its server again. */
    expect(await read({ here: removedAt(landed - HOUR) })).toMatchObject({ inForce: { choice: OWN }, notUsed: null });
    /* RED WHEN: a time of the last removal that was not read passes for no removal. */
    expect(await read({ here: removedAt(undefined) })).toMatchObject({ inForce: null, unread: expect.any(String) });
  });

  it("the company's own server chosen before a removal and recorded after it", async () => {
    await onTheDevice();
    await adaChooses(OWN);
    const chosenAt = now;
    now += 2 * HOUR;
    await recordedFrom(ADA);
    /* RED WHEN: a server the leaver runs goes on proving because the choice made while they were a signer landed late. */
    expect(await read({ here: removedAt(chosenAt + HOUR) })).toMatchObject({
      inForce: null,
      notUsed: { choice: OWN, why: 'before-a-removal' }
    });
  });

  it('a hosted service a removed admin chose is not used either', async () => {
    await onTheDevice();
    await adaChooses(HOSTED);
    await recordedFrom(ADA);
    const { version } = (await kept()).at(-1)!;
    /* RED WHEN: only the company's own server ends with who chose it, so a leaver's choice goes on being given payments. */
    expect(await read({ here: withoutAda(version) })).toMatchObject({
      inForce: null,
      notUsed: { choice: HOSTED, why: 'before-a-removal' }
    });
  });

  it('a hosted service a seated admin chose goes on after somebody else is removed', async () => {
    await onTheDevice();
    await adaChooses(HOSTED);
    await recordedFrom(ADA);
    /* RED WHEN: every removal turns off a service nobody who left can read. */
    expect(await read({ here: removedAt(now + HOUR) })).toMatchObject({ inForce: { choice: HOSTED }, notUsed: null });
  });

  it('the newest one held back or altered means the device, and never the one before it', async () => {
    const service = (await kept()).at(-1)!;
    const off = await onTheDevice();
    const without = (v: number) => (all: readonly SealedCompanyRecord[]) => all.filter((r) => r.version !== v);
    /* RED WHEN: a service hides the "off", or an older version, and the choice before it is read in its place. */
    for (const v of [off.version, service.version]) {
      const got = await read({ served: without(v) });
      expect(got).toMatchObject({
        inForce: null,
        unread: expect.stringMatching(new RegExp(`version ${v} `, 'u')),
        next: null
      });
    }
    expect(await read({ served: () => [] })).toMatchObject({ inForce: null, unread: expect.any(String), next: null });
    const swapped = signed(off.version, { choice: OWN, signedAt: now, over: digestOf(service) });
    const other = await read({ served: (all) => [...without(off.version)(all), swapped] });
    /* RED WHEN: other bytes at the newest number are read, though the records name another. */
    expect(other).toMatchObject({
      inForce: null,
      unread: expect.stringMatching(/not given as the company's records name it/u)
    });
    /* An admin may file over a version nobody can read: it takes the next number, over what the records name. */
    expect(other.next).toMatchObject({ version: off.version + 1, over: digestOf(off) });
  });

  it('a newest one this seat cannot open, over a service that was in force', async () => {
    await onTheDevice();
    const service = await adaChooses(OWN);
    await recordedFrom(ADA);
    const sealed = sealCompanyProver({
      company: CO,
      version: service.version + 1,
      sealing: { key: newSymmetricKey(), epoch: 0 },
      choice: { choice: ON_THIS_DEVICE, signedAt: now, over: digestOf(service) },
      signers: [{ id: BO.seat, wrappingPublicKey: READER.publicKey }]
    });
    const rec = signCompanyFiling(sealed, ADA.signingSecret as Hex);
    await (await recordsUnder(CO)).put(rec);
    await ADA.entered.enter([companyRecordEntry(rec)]);
    /* RED WHEN: a choice that does not open here, waiting or recorded, is passed over for the service before it. */
    expect(await read()).toMatchObject({ inForce: null, unread: expect.stringMatching(/does not open/u) });
    await recordedFrom(ADA);
    expect(await read()).toMatchObject({ inForce: null, unread: expect.stringMatching(/does not open/u) });
    expect((await read()).next).toMatchObject({ version: rec.version + 1, over: digestOf(rec) });
  });

  it('a read of the choice asks when no earlier version was recorded, and says one thing at a time', async () => {
    await onTheDevice();
    await adaChooses(OWN);
    now += 25 * HOUR;
    await recordedFrom(ADA);
    let when = 0;
    const counted = (here: DirectoryHere): DirectoryHere => ({
      ...here,
      records: {
        ...here.records,
        landedOf: async (batch) => {
          when += 1;
          return (await here.records.landedOf?.(batch)) ?? null;
        }
      }
    });
    expect(await read({ here: counted })).toMatchObject({ notUsed: { why: 'recorded-too-late' } });
    /* RED WHEN: a payment's read also works out what the company used before, a question for each service it ever recorded. */
    expect(when).toBe(1);
    await adaChooses(ON_THIS_DEVICE);
    /* RED WHEN: a person who turned the service off is still told to choose it again. */
    expect(await read()).toMatchObject({ inForce: { choice: ON_THIS_DEVICE }, notUsed: null });
    await recordedFrom(ADA);
    when = 0;
    expect(await read({ here: counted })).toMatchObject({ inForce: { choice: ON_THIS_DEVICE }, notUsed: null });
    expect(when).toBe(0);
  });

  it('one given up and shown more than a day after it was signed', async () => {
    await onTheDevice();
    const rec = await adaChooses(OWN);
    now += 25 * HOUR;
    await recordedFrom(ADA);
    /* RED WHEN: a service keeps an unrecorded choice back and brings it out when it suits it. */
    expect(await read()).toMatchObject({
      inForce: null,
      recorded: digestOf(rec),
      unread: null,
      notUsed: { choice: OWN, seat: ADA.seat, why: 'recorded-too-late' },
      waiting: null
    });
  });

  it('one a recovery of the records brought back, though it was in force before', async () => {
    await onTheDevice();
    await adaChooses(OWN);
    await recordedFrom(ADA);
    expect(proverInForce(await read())).toEqual(OWN);
    await aRecordFiledBy(ADA, 'after_the_choice').then((e) => ADA.entered.enter([e]));
    await recordedFrom(ADA);
    const last = acmeChain.landed.length - 1;
    const was = acmeChain.landed[last]!;
    acmeChain.landed[last] = { ...was, recovered: true };
    /* RED WHEN: a recovery gives up the batch that turned a service off, and the service before it is used again. */
    expect(await read()).toMatchObject({
      inForce: null,
      notUsed: { choice: OWN, why: 'before-a-recovery' }
    });
    expect((await usedBefore()).servedBefore).toContainEqual(OWN);
    acmeChain.landed[last] = was;
    expect(proverInForce(await read())).toEqual(OWN);
    expect((await usedBefore()).servedBefore).not.toContainEqual(OWN);
  });

  it('one numbered above the newest choice, made over a version that was never recorded', async () => {
    const stands = await onTheDevice();
    /* Given up earlier today: an "off" the service kept back, and the "on" made over it. */
    const hiddenOff = signed(stands.version + 1, { choice: ON_THIS_DEVICE, signedAt: now, over: digestOf(stands) });
    const own = await adaChooses(ON_THIS_DEVICE);
    await adaChooses(OWN, digestOf(hiddenOff));
    await recordedFrom(ADA);
    /* RED WHEN: a service shows an old choice at the number after the newest and it counts over it. */
    expect(await read()).toMatchObject({ inForce: null, notUsed: { why: 'over-another-choice' } });
    expect((await kept()).at(-2)!.version).toBe(own.version);
  });

  it('one at the same number as the newest, listed first or last', async () => {
    for (const first of [true, false]) {
      const stands = await onTheDevice();
      const own = await adaChooses(ON_THIS_DEVICE);
      const old = signed(own.version, { choice: OWN, signedAt: now, over: digestOf(stands) });
      const entry = signManifestEntry(CO, companyRecordEntry(old), ADA.signingSecret as Hex);
      const honest = treeServiceOf(serviceSource(apiAs('ada'), CO));
      const lies = {
        served: (all: readonly SealedCompanyRecord[]) => [...all, old],
        tree: first
          ? listingFirst(entry)
          : { ...honest, pending: async (c: string, root: Hex) => [...((await honest.pending(c, root)) ?? []), entry] }
      };
      await recordedFrom(ADA, lies.tree);
      /* RED WHEN: the service chooses which of two entries for one number is recorded. */
      expect(await read(lies)).toMatchObject({ inForce: { choice: ON_THIS_DEVICE }, recorded: digestOf(own) });
    }
  });

  it('one signed before a recovery and recorded after it, and one signed since counts', async () => {
    await onTheDevice();
    const rec = await adaChooses(OWN);
    now += HOUR;
    await aRecordFiledBy(BO, 'the_recovery', 'proposal').then((e) => BO.entered.enter([e]));
    const only = treeServiceOf(serviceSource(apiAs('ada'), CO));
    const without: TreeService = {
      ...only,
      pending: async (c, root) =>
        ((await only.pending(c, root)) ?? []).filter((e) => JSON.stringify(e).includes('the_recovery'))
    };
    letGoOfEntered(CO, () => true);
    await recordedFrom(ADA, without);
    const at = acmeChain.landed.length - 1;
    const was = acmeChain.landed[at]!;
    acmeChain.landed[at] = { ...was, recovered: true };
    now += HOUR;
    await recordedFrom(ADA);
    /* RED WHEN: a service a recovery undid is recorded again within its day, and the vault's secret goes to it. */
    expect(await read()).toMatchObject({
      inForce: null,
      recorded: digestOf(rec),
      notUsed: { choice: OWN, why: 'before-a-recovery' }
    });
    await adaChooses(HOSTED);
    await recordedFrom(ADA);
    expect(await read()).toMatchObject({ inForce: { choice: HOSTED }, notUsed: null });
    acmeChain.landed[at] = was;
  });

  it('a service a recovery gave up is still said to have been used', async () => {
    const off = await onTheDevice();
    const gone = signed(off.version + 1, {
      choice: { prover: 'own', at: 'https://gone.acme.example' },
      signedAt: now,
      over: digestOf(off)
    });
    const lies = { served: (all: readonly SealedCompanyRecord[]) => [...all, gone] };
    const recovered = (here: DirectoryHere) => ({ ...here, records: { ...here.records, lastRecovery: now + 1 } });
    /* RED WHEN: what a service saw before a recovery is not said, because the records name its choice no more. */
    expect((await usedBefore({ ...lies, here: recovered })).servedBefore).toContainEqual({
      prover: 'own',
      at: 'https://gone.acme.example'
    });
    expect((await usedBefore(lies)).servedBefore).not.toContainEqual({
      prover: 'own',
      at: 'https://gone.acme.example'
    });
  });

  it('a number nobody signed never becomes the next one, and one a seat signed in turn does', async () => {
    const off = await onTheDevice();
    const at = (version: number, seat: Seat) =>
      signed(version, { choice: OWN, signedAt: now, over: digestOf(off) }, seat);
    const nobody = { ...ADA, signingSecret: newSymmetricKey() };
    const next = async (...more: readonly SealedCompanyRecord[]) =>
      (await read({ served: (all) => [...all, ...more] })).next?.version;
    /* RED WHEN: a service serves a number of its own, and the next choice filed is the last there can be. */
    expect(await next(at(2_147_483_646, nobody))).toBe(off.version + 1);
    expect(await next(at(off.version + 1, nobody))).toBe(off.version + 1);
    expect(await next(at(2_147_483_646, BO))).toBe(off.version + 1);
    /* RED WHEN: a version a seat signed and no record names is not counted, and every later filing is refused as filed. */
    expect(await next(at(off.version + 1, BO), at(off.version + 2, ADA))).toBe(off.version + 3);
  });
});
