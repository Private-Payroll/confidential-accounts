/**
 * Every filing a device makes is entered in the company's records by the seat that filed it, as the digest of what it signed, once the service has kept it.
 * A filing whose entry is missing is never anchored, so no other device believes it until a seat's device enters the entry its filer signed.
 */
import { bodyField } from 'vaults-core/testing/answer-body.js';
import { describe, expect, it, vi } from 'vitest';

import { TEST_NETWORK_COLOUR } from '../testing/a-test-network.js';
vi.mock('midnight-identity/network', async (original) =>
  (await import('../testing/a-test-network.js')).aBuildForTheTestNetwork(original)
);
import { identityFromSecret } from 'midnight-identity';
import { signJoinCode } from 'midnight-identity/profile/join-code';
import { pureCircuits } from 'vaults-contracts/account';
import { newWrappingKeypair } from 'vaults-core/core/crypto.js';
import { carriedEntryRefusal } from 'vaults-core/midnight/carried-entry.js';
import {
  companyRecordEntry,
  runEntry,
  signedWithItsEntry,
  signManifestEntry
} from 'vaults-core/midnight/record-manifest.js';
import { toCompanyWire } from 'vaults-core/midnight/sealed-record-wire.js';
import { payeeFor } from 'vaults-core/testing/payees.js';
import { recordEnteredHere } from 'vaults-web-shared/carried-entries-entered.js';
import { inviteHere } from 'vaults-web-shared/invitation-on-device.js';
import { type InvitingCompany } from 'vaults-web-shared/invitation-refusals.js';
import { acceptAsPayeeHere, openInvitationHere } from 'vaults-web-shared/invitation-taken-on-device.js';
import { admitHere, type PeopleDevice, readPeopleHere, setStatusHere } from 'vaults-web-shared/people-on-device.js';
import { FiledNotEntered } from 'vaults-web-shared/record-entered-here.js';
import { manifestServiceOf, serviceSource } from 'vaults-web-shared/records-source.js';
import { drawRunHere } from 'vaults-web-shared/run-drawn-here.js';
import { signedClaimRefusal } from 'vaults-web-shared/signed-claim-refusal.js';
import { enteredHere } from 'vaults-web-shared/testing/records-entered.js';
import { listsOver, viewOver, writesOver } from 'vaults-web-shared/testing/writes-over-a-send.js';

import { theNetwork } from '../network-setting.js';
import {
  ACME,
  acmeDirectory,
  aCompanyOfTwoSeats,
  ADA,
  ADDRESS,
  apiAs,
  aRecordFiledBy,
  BO,
  CO,
  entriesHeld,
  fileDatabaseOwner,
  fromAda,
  KEY,
  LABEL,
  newestPerson,
  ORIGIN,
  readCompany,
  type Seat,
  sendAs,
  store
} from './a-company-of-two-seats.test-support.js';
import { runRoutes } from './run-routes.js';
/** The day a payee leaves when a test marks them a leaver: their first day, with no month raised yet to leave out. */
const LEFT = { leavingDate: '2026-10-01', pastDraft: async (): Promise<string[]> => [] };

aCompanyOfTwoSeats((app, deps) => {
  app.use(
    runRoutes({
      signedIn: deps.signedIn,
      member: deps.member,
      store: store(),
      wiring: () => 'simulated',
      directoryOf: deps.directoryOf
    })
  );
});

const NETWORK = theNetwork();
const peopleOn = (s: Seat): PeopleDevice => ({
  company: ACME as InvitingCompany,
  signingSecret: s.signingSecret,
  signedInAs: s.person,
  view: listsOver(sendAs(s.person), ACME.id),
  writes: writesOver(sendAs(s.person)),
  directory: acmeDirectory,
  network: NETWORK,
  claimRefusal: signedClaimRefusal,
  entered: s.entered
});
/** What the company's manifest holds for one record, without who signed it. */
const enteredFor = async (store_: string, id: string) =>
  (await entriesHeld(CO))
    .filter((e) => e.store === store_ && e.id === id)
    .map(({ filedBy, ...body }) => ({ ...body, by: filedBy.publicKey }));

describe('THE ONE FILING CALL', () => {
  it('a person invited, admitted and made a leaver on a device is entered at each version, as the version the service keeps', async () => {
    const made = await inviteHere(
      ACME,
      ADA,
      'employee',
      {
        name: 'Pat',
        email: 'pat@acme.co',
        title: 'Engineer',
        asset: TEST_NETWORK_COLOUR,
        baseAmount: 500_001n,
        classification: 'full-time' as const,
        startDate: '2026-10-01'
      },
      ORIGIN,
      writesOver(fromAda)
    );
    const id = made.person!;
    /* RED WHEN: a person invited from a device is not entered, or is entered as other bytes than the record the service kept. */
    expect(await enteredFor('company', id)).toEqual([
      { ...companyRecordEntry((await newestPerson(id))!), by: ADA.statement.signingKey }
    ]);
    /* RED WHEN: a person invited from a device is filed without the entry its filer signed, so no other seat could enter it were it lost. */
    expect(carriedEntryRefusal((await newestPerson(id))!)).toBeNull();
    const code = signJoinCode(identityFromSecret(new Uint8Array(32).fill(61)), LABEL, 'usr_61', {
      kind: 'payee',
      address: payeeFor('3d'.repeat(32), NETWORK).bech32,
      payslipKey: newWrappingKeypair().publicKey
    });
    const accepted = await acceptAsPayeeHere(await openInvitationHere(made.link, sendAs(null)), code, sendAs('usr_61'));
    const here = (await readPeopleHere(peopleOn(ADA))).people.find((p) => p.person.id === id)!;
    await admitHere(peopleOn(ADA), here, accepted.fingerprint);
    /* RED WHEN: an admission filed from a device is not entered. */
    expect((await enteredFor('company', id)).at(-1)).toEqual({
      ...companyRecordEntry((await newestPerson(id))!),
      by: ADA.statement.signingKey
    });
    const admitted = (await readPeopleHere(peopleOn(ADA))).people.find((p) => p.person.id === id)!;
    await setStatusHere(peopleOn(ADA), admitted, 'leaver', LEFT);
    /* RED WHEN: a change of where a person stands is not entered. */
    expect((await enteredFor('company', id)).map((e) => e.version)).toEqual([1, 2, 3]);
    expect((await enteredFor('company', id)).at(-1)!.digest).toBe(companyRecordEntry((await newestPerson(id))!).digest);
    /* RED WHEN: a change of where a person stands is filed without the entry its filer signed. */
    expect(carriedEntryRefusal((await newestPerson(id))!)).toBeNull();
  });

  it('a run drawn on a device is entered as version one, as the digest of the run its seat signed', async () => {
    /* Somebody active to pay: invited, accepted and admitted on devices. */
    const made = await inviteHere(
      ACME,
      ADA,
      'employee',
      {
        name: 'Ro',
        email: 'ro@acme.co',
        title: 'Engineer',
        asset: TEST_NETWORK_COLOUR,
        baseAmount: 500_002n,
        classification: 'full-time' as const,
        startDate: '2026-10-01'
      },
      ORIGIN,
      writesOver(fromAda)
    );
    const code = signJoinCode(identityFromSecret(new Uint8Array(32).fill(62)), LABEL, 'usr_62', {
      kind: 'payee',
      address: payeeFor('3e'.repeat(32), NETWORK).bech32,
      payslipKey: newWrappingKeypair().publicKey
    });
    const accepted = await acceptAsPayeeHere(await openInvitationHere(made.link, sendAs(null)), code, sendAs('usr_62'));
    await admitHere(
      peopleOn(ADA),
      (await readPeopleHere(peopleOn(ADA))).people.find((p) => p.person.id === made.person)!,
      accepted.fingerprint
    );
    const run = await drawRunHere(
      {
        view: viewOver(apiAs('ada'), CO),
        accountId: CO,
        viewingKey: KEY,
        keyEpoch: 0,
        signingSecret: ADA.signingSecret,
        company: { account: ADDRESS, label: LABEL },
        by: 'ada',
        entered: ADA.entered,
        records: {
          people: () => readPeopleHere(peopleOn(ADA)),
          runs: async () => await readCompany((reads) => reads.listRuns()),
          proposals: async () => await readCompany((reads) => reads.listProposals()),
          directory: acmeDirectory,
          roundIdentity: pureCircuits
        }
      },
      { period: '2026-12' }
    );
    /* RED WHEN: a run drawn from a device is not entered, or is entered as the service keeps it rather than as its seat signed it. */
    expect(await enteredFor('run', run.id)).toEqual([
      { ...runEntry(CO, (await readCompany((reads) => reads.getRun(run.id)))!, 1), by: ADA.statement.signingKey }
    ]);
  });

  it('a filing whose entry the service refuses is said to be filed and not entered, and nothing of it is entered', async () => {
    const first = await aRecordFiledBy(ADA, 'emp_refused_e1');
    await ADA.entered.enter([await aRecordFiledBy(ADA, 'emp_refused_e1')]);
    const before = (await entriesHeld(CO)).length;
    const said = await ADA.entered.enter([first]).then(
      () => null,
      (e: unknown) => e
    );
    /* RED WHEN: a refused entry is swallowed, or said as any other failure, so the page reads its filing as believed everywhere. */
    expect(said).toBeInstanceOf(FiledNotEntered);
    expect(said instanceof Error ? said.message : '').toMatch(/its entry in the company's records was not kept/u);
    expect(await entriesHeld(CO)).toHaveLength(before);
  });

  it('a filing the service refuses is never entered: neither a person invited nor a change of where a person stands', async () => {
    const made = await inviteHere(
      ACME,
      ADA,
      'employee',
      {
        name: 'Sam',
        email: 'sam@acme.co',
        title: 'Engineer',
        asset: TEST_NETWORK_COLOUR,
        baseAmount: 500_003n,
        classification: 'full-time' as const,
        startDate: '2026-10-01'
      },
      ORIGIN,
      writesOver(fromAda)
    );
    const here = (await readPeopleHere(peopleOn(ADA))).people.find((p) => p.person.id === made.person)!;
    const watched = enteredHere();
    const refusing = async () => ({ status: 409, body: { error: 'the service kept another version of this record' } });
    await expect(
      inviteHere(
        ACME,
        { ...ADA, entered: watched },
        'employee',
        {
          name: 'Kim',
          email: 'kim@acme.co',
          title: 'Engineer',
          asset: TEST_NETWORK_COLOUR,
          baseAmount: 500_004n,
          classification: 'full-time' as const,
          startDate: '2026-10-01'
        },
        ORIGIN,
        writesOver(refusing)
      )
    ).rejects.toThrow(/the service kept another version of this record/u);
    await expect(
      setStatusHere(
        { ...peopleOn(ADA), view: listsOver(refusing, ACME.id), writes: writesOver(refusing), entered: watched },
        here,
        'leaver',
        LEFT
      )
    ).rejects.toThrow();
    /* RED WHEN: a person's filing is entered before the service keeps it, so a record the service refused is anchored as the newest. */
    expect(watched.filed).toEqual([]);
  });
});

describe('EVERY FILING CARRIES THE ENTRY ITS FILER SIGNED', () => {
  it("the service keeps and serves it, and keeps no version whose entry is another seat's", async () => {
    const rec = signedWithItsEntry(
      {
        company: CO,
        kind: 'vault-info',
        id: 'vlt_carried',
        version: 1,
        keyEpoch: 0,
        sealed: { iv: 'iv', tag: 't', body: 'b' },
        wrapped: []
      },
      ADA.signingSecret
    );
    const put = (body: unknown) =>
      sendAs('ada')(`/api/accounts/${CO}/records/vault-info/vlt_carried/1`, {
        method: 'PUT',
        body: JSON.stringify(body)
      });
    /* RED WHEN: the service keeps a version carrying an entry another seat signed, which no device could ever enter for it. */
    expect(
      (await put(toCompanyWire({ ...rec, entry: signManifestEntry(CO, companyRecordEntry(rec), BO.signingSecret) })))
        .body
    ).toMatchObject({ refused: 'not-its-entry' });
    expect((await put(toCompanyWire(rec))).status).toBe(201);
    /* RED WHEN: the entry is dropped where the service keeps the version, so no other device can enter it. */
    expect(
      bodyField(bodyField(await apiAs('bo')(`/api/accounts/${CO}/records/vault-info/vlt_carried/1`), 'filed'), 'body')
    ).toBe(toCompanyWire(rec).body);
  });

  it("a person admitted whose entry was lost is entered from another seat's device and then believed there", async () => {
    const made = await inviteHere(
      ACME,
      ADA,
      'employee',
      {
        name: 'Lee',
        email: 'lee@acme.co',
        title: 'Engineer',
        asset: TEST_NETWORK_COLOUR,
        baseAmount: 500_005n,
        classification: 'full-time' as const,
        startDate: '2026-10-01'
      },
      ORIGIN,
      writesOver(fromAda)
    );
    const id = made.person!;
    const code = signJoinCode(identityFromSecret(new Uint8Array(32).fill(65)), LABEL, 'usr_65', {
      kind: 'payee',
      address: payeeFor('3e'.repeat(32), NETWORK).bech32,
      payslipKey: newWrappingKeypair().publicKey
    });
    const accepted = await acceptAsPayeeHere(await openInvitationHere(made.link, sendAs(null)), code, sendAs('usr_65'));
    const here = (await readPeopleHere(peopleOn(ADA))).people.find((p) => p.person.id === id)!;
    await admitHere(peopleOn(ADA), here, accepted.fingerprint);
    await fileDatabaseOwner()`DELETE FROM manifest_entries WHERE company = ${CO} AND record_key = ${`company:person:${id}`} AND version = ${2}`;
    expect((await readPeopleHere(peopleOn(BO))).notBelieved).toContain(id);
    const source = serviceSource(apiAs('bo'), CO);
    /* Bo's step's view, as a stand-in: the record's versions and entries through the company's source, the records held as the directory reads them. */
    const view: Parameters<typeof recordEnteredHere>[0]['view'] = {
      company: CO,
      declare: () => undefined,
      records: (asked) => source.records(asked),
      manifest: manifestServiceOf(source),
      directory: () => acmeDirectory(),
      held: (asked) => acmeDirectory(asked)
    };
    const swept = await recordEnteredHere({ accountId: CO, view }, 'person', id);
    /* RED WHEN: only the seat that admitted a person can enter the admission again, so every other device refuses them until it acts. */
    expect(swept).toEqual({ entered: 1, refused: null });
    expect((await readPeopleHere(peopleOn(BO))).people.find((p) => p.person.id === id)?.person.status).toBe('active');
    expect((await enteredFor('company', id)).at(-1)).toEqual({
      ...companyRecordEntry((await newestPerson(id))!),
      by: ADA.statement.signingKey
    });
  });
});
