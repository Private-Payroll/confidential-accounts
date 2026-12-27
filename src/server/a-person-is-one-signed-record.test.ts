/**
 * A person on a payroll is one signed record, kept with the company's other records and filed through the company-record route by a seat the directory names.
 */
import express from 'express';
import { identityFromSecret } from 'midnight-identity';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import type { CompanyLabel } from 'midnight-identity/profile/company-label';
import { signDirectoryEntry, signRecordsKey } from 'midnight-identity/profile/records-key';
import {
  canonical,
  type Hex,
  newSigningKeypair,
  newSymmetricKey,
  newWrappingKeypair,
  wrapKey
} from 'vaults-core/core/crypto.js';
import { openPerson, peopleOnTheWire, peopleServed, sealPerson } from 'vaults-core/core/person-record.js';
import type { RosterEmployee, SealedAccount } from 'vaults-core/core/types.js';
import { companyRecordEntry, signedWithItsEntry } from 'vaults-core/midnight/record-manifest.js';
import { fromCompanyWire, type SealedCompanyRecord, toCompanyWire } from 'vaults-core/midnight/sealed-record-wire.js';
import type { ChainHolders, DirectoryEntry, DirectoryFiling } from 'vaults-core/midnight/seat-directory.js';
import { directoryEntryMade } from 'vaults-core/midnight/seat-directory.js';
import { aSealedAccount } from 'vaults-core/testing/a-sealed-account-of-members.js';
import { bodyField } from 'vaults-core/testing/answer-body.js';
import { accountAddressFrom, companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import { portOf } from 'vaults-core/testing/port-of.js';
import { HttpCompanyRecordStore } from 'vaults-web-shared/http-company-record-store.js';
import type { InvitationSend as WireSend } from 'vaults-web-shared/invitation-refusals.js';
import { FilingNotBelieved, RecordWithheld } from 'vaults-web-shared/sealed-store-refusals.js';
import { leavesOfTheContract, seatOpenedFor } from 'vaults-web-shared/testing/directory-seats.js';
import { noRetirementOnChain } from 'vaults-web-shared/testing/directory-seats.js';
import { heldEntering } from 'vaults-web-shared/testing/record-tree-double.js';
import { readRoutesOverSend } from 'vaults-web-shared/testing/service-routes-in-memory.js';
import { storeReachOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { directoryJudge } from 'vaults-web-shared/vault-page-doors.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type PostgresStore } from '../db/postgres-store.js';
import type { CompanyWriteScopeOf } from '../db/scopes.js';
import type { PostgresCompanyRecords } from '../db/vault-records.js';
import { aDatabaseForThisFile } from '../testing/fresh-store.js';
import { keptNowIn } from '../testing/kept-now.js';
import { theMembersScope } from '../testing/scopes-through-their-checks.js';
import { signedInByTheTestHeader } from '../testing/signed-in-here.js';
import { companyRecordsRoutes, fileCompanyRecord } from './company-records-route.js';
import { companyCheck } from './readers-route.js';
import { type DirectoryChainRead, directoryOf, seatDirectoryRoutes } from './seat-directory-route.js';

const CO = 'acc_people';
const OTHER = 'acc_people_other';
const LABEL = companyLabelFrom(`co_${'d1'.repeat(32)}`);
const OTHER_LABEL = companyLabelFrom(`co_${'d2'.repeat(32)}`);
const ADDRESS = accountAddressFrom('d0'.repeat(32));
const OTHER_ADDRESS = accountAddressFrom('e0'.repeat(32));
const KEY = newSymmetricKey();
const OTHER_KEY = newSymmetricKey();

interface Seat {
  person: string;
  seat: string;
  signing: { secret: Hex; publicKey: Hex };
  entry: DirectoryEntry;
  committeeKey: { tag: string; value: string };
  n: number;
}
const seatOf = (person: string, n: number, label = LABEL, address = ADDRESS, company = CO, viewingKey = KEY): Seat => {
  const identity = identityFromSecret(new Uint8Array(32).fill(n));
  const signing = newSigningKeypair();
  const committeeKey = committeeKeyFor(identity, label) as { tag: string; value: string };
  /* The seat as a seating device makes it: its leaf commits to this wallet key, and its opening shows that. */
  const { seat, opening } = seatOpenedFor(committeeKey, n);
  const signed = signDirectoryEntry(
    identity,
    label,
    address,
    new Uint8Array(32).fill(n + 100),
    signing.publicKey,
    seat
  );
  return {
    n,
    person,
    seat,
    signing,
    committeeKey,
    entry: directoryEntryMade({
      company,
      person,
      committeeKey,
      signed,
      opening,
      signingSecret: signing.secret,
      viewingKey
    })
  };
};
const ADA = seatOf('ada', 1);
const BO = seatOf('bo', 2);
const EVE = seatOf('eve', 9, OTHER_LABEL, OTHER_ADDRESS, OTHER, OTHER_KEY);

const accountOf = (id: string, members: string[], label: CompanyLabel, address: string): SealedAccount =>
  aSealedAccount(id, members, {
    createdAt: 'now',
    signerCount: 2,
    sealedRoster: { iv: '', tag: '', body: '' },
    companyLabel: label,
    contractAddress: address
  });

let base = '';
let server: ReturnType<express.Express['listen']>;
const db = aDatabaseForThisFile();
const store = (): PostgresStore => db().store;
const keptNow = keptNowIn(store);
/** The company's records, its roster and its people among them, as the service keeps them, on the same database. */
const records = (): PostgresCompanyRecords => db().records;
/** The scope the company check makes for `person` in `company`, or a refusal when they are not its member. */
const membersScope = (person: string, company: string): Promise<CompanyWriteScopeOf> =>
  theMembersScope(db().sql, person, company);
/** The company's records read and filed under the scope the check makes for one of its members. */
const recordsUnder = async (company: string) =>
  records().under(await membersScope(company === OTHER ? 'eve' : 'ada', company));
let chain: ChainHolders | null = null;
/** The chain as the server reads it, each company's account on its own once both are set up; `chain` while they are. */
const chains = new Map<string, ChainHolders | null>();
const chainRead: DirectoryChainRead = async (id) => {
  const c = chains.has(id) ? chains.get(id)! : chain;
  return c === null ? null : { ...c, retiredOnChain: () => null };
};

const sendAs =
  (person: string | null): WireSend =>
  async (path, init) => {
    const r = await fetch(base + path, {
      method: init.method,
      ...(init.body === undefined ? {} : { body: init.body }),
      headers: { 'content-type': 'application/json', ...(person ? { 'x-test-person': person } : {}) }
    });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };

beforeAll(async () => {
  await keptNow.account(accountOf(CO, ['ada', 'bo'], LABEL, ADDRESS));
  await keptNow.account(accountOf(OTHER, ['eve'], OTHER_LABEL, OTHER_ADDRESS));
  const app = express();
  const signedIn = signedInByTheTestHeader(() => db().sql);
  const member = companyCheck;
  app.use(seatDirectoryRoutes({ signedIn, member, store: store(), chain: chainRead }));
  app.use(
    companyRecordsRoutes({
      signedIn,
      member,
      records: records(),
      store: store(),
      directoryOf: (scope) => directoryOf(store(), chainRead, scope)
    })
  );
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  base = `http://127.0.0.1:${portOf(server)}`;
  const seated = (seats: Seat[]): ChainHolders => ({
    seats: { committee: seats.map((s) => s.committeeKey), threshold: 1, seats: seats.map((s) => s.seat) },
    approvals: 1,
    seatBar: 1
  });
  chain = seated([ADA, BO]);
  for (const [s, v] of [
    [ADA, 1],
    [BO, 2]
  ] as const) {
    const r = await sendAs(s.person)(`/api/accounts/${CO}/directory/${v}`, {
      method: 'PUT',
      body: JSON.stringify({
        company: CO,
        version: v,
        change: { kind: 'claim', entry: s.entry }
      } satisfies DirectoryFiling)
    });
    expect(r.status).toBe(201);
  }
  chain = seated([EVE]);
  expect(
    (
      await sendAs('eve')(`/api/accounts/${OTHER}/directory/1`, {
        method: 'PUT',
        body: JSON.stringify({ company: OTHER, version: 1, change: { kind: 'claim', entry: EVE.entry } })
      })
    ).status
  ).toBe(201);
  /* Bo is seated on the chain; his claim carries no invitation, so no device believes his seat. */
  chain = seated([ADA, BO]);
  chains.set(CO, seated([ADA, BO]));
  chains.set(OTHER, seated([EVE]));
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

/** `sendAs`, the way a device's view reads through it: the directory and the reads of many records are this server's, the newest versions entered are not kept here. */
const viewedSend = (person: string | null): WireSend =>
  readRoutesOverSend(sendAs(person), { directory: true, joined: true, newest: 'none-entered' });

const dana = (over: Partial<RosterEmployee> = {}): RosterEmployee => ({
  id: 'emp_dana',
  accountId: CO,
  name: 'Dana Whitfield',
  email: 'dana@acme.co',
  title: 'Engineer',
  asset: 'TEST',
  baseAmount: 620000n,
  startDate: '2026-10-01',
  status: 'pending',
  wrappingPublicKey: null,
  handedOverBy: null,
  admittedBy: null,
  admittedAt: null,
  selfRaised: false,
  address: null,
  ...over
});
/** A person version filed through the one filing check every people route files through (`fileCompanyRecord`), in `person`'s session. */
const put = async (person: string, rec: SealedCompanyRecord, signer: Hex | null) => {
  const scope = await membersScope(person, rec.company);
  return fileCompanyRecord(
    {
      records: records().under(scope),
      accountOf: () =>
        store()
          .at(scope)
          .read((r) => r.getAccount()),
      directoryNow: () => directoryOf(store(), chainRead, scope)
    },
    person,
    { company: rec.company, kind: 'person', id: rec.id },
    rec.version,
    JSON.parse(JSON.stringify(toCompanyWire(signer === null ? rec : signedWithItsEntry(rec, signer))))
  );
};

describe("A PERSON IS FILED FROM A SEAT'S DEVICE, AND THE SERVICE KEEPS THAT ONE COPY WITH THE COMPANY'S RECORDS", () => {
  it("A PERSON A SEAT FILED IS KEPT WITH THE COMPANY'S OTHER RECORDS AND NOWHERE ELSE, AND THE NEXT VERSION REPLACES IT", async () => {
    expect((await put('ada', sealPerson(dana(), 1, 0, KEY), ADA.signing.secret)).status).toBe(201);
    /* RED WHEN: a person is filed anywhere but the store of the company's records. */
    expect((await (await recordsUnder(CO)).peopleOf()).map((r) => [r.id, r.version, r.facts?.status])).toEqual([
      ['emp_dana', 1, 'pending']
    ]);
    expect(await (await recordsUnder(OTHER)).peopleOf()).toEqual([]);
    const key = newWrappingKeypair().publicKey;
    expect(
      (await put('ada', sealPerson(dana({ wrappingPublicKey: key, title: 'Lead' }), 2, 0, KEY), ADA.signing.secret))
        .status
    ).toBe(201);
    /* RED WHEN: a reader takes the first version, not the newest. */
    const [newest] = await (await recordsUnder(CO)).peopleOf();
    expect(openPerson(newest!, KEY).title).toBe('Lead');
    /* RED WHEN: the payslip key the person's slips are sealed to is kept beside the seal, where the service reads it. */
    expect(newest!.facts).toEqual({ status: 'pending' });
    expect(openPerson(newest!, KEY).wrappingPublicKey).toBe(key);
    /* Nothing readable about the person is kept beside the seal; the salary by its field's name, since its digits are hex and could match ciphertext by chance. */
    const stored = canonical(await (await recordsUnder(CO)).versions('person', 'emp_dana'));
    for (const text of ['Dana Whitfield', 'dana@acme.co', 'Lead', 'baseAmount', key])
      expect(stored).not.toContain(text);
  });

  it("REFUSES AN UNSIGNED PERSON, ONE SIGNED IN ANOTHER'S SESSION, A ROLE THAT MAY NOT FILE ONE, AND KEEPS AN ID APART PER COMPANY", async () => {
    const next = sealPerson(dana({ title: 'Staff' }), 3, 0, KEY);
    /* RED WHEN: a person record nobody signed is filed. */
    expect((await put('ada', next, null)).body).toMatchObject({ refused: 'not-signed' });
    /* RED WHEN: a person record signed by one seat is filed in another person's session. */
    expect((await put('bo', next, ADA.signing.secret)).body).toMatchObject({ refused: 'no-entry' });
    /* RED WHEN: the company check makes a member of another company a scope to file a person into this one. */
    await expect(membersScope('eve', CO)).rejects.toThrow(/not a member/u);
    /* RED WHEN: the general record route files a person past the people routes' rules - a second door for the same record. */
    const twin = await sendAs('ada')(`/api/accounts/${CO}/records/person/emp_dana/3`, {
      method: 'PUT',
      body: JSON.stringify(toCompanyWire(signedWithItsEntry(next, ADA.signing.secret)))
    });
    expect([twin.status, bodyField(twin.body, 'refused')]).toEqual([405, 'not-this-route']);
    /* RED WHEN: an id on another company's payroll is refused here, or filing it changes that company's person. */
    const theirs = sealPerson(dana({ id: 'emp_dana', accountId: OTHER }), 1, 0, OTHER_KEY);
    expect((await put('eve', theirs, EVE.signing.secret)).status).toBe(201);
    /* RED WHEN: a person is served to another company by id. */
    const served = await sendAs('eve')(`/api/accounts/${OTHER}/records/person/emp_dana`, { method: 'GET' });
    expect(served.body).toMatchObject({ filed: toCompanyWire(signedWithItsEntry(theirs, EVE.signing.secret)) });
    expect((await (await recordsUnder(CO)).versions('person', 'emp_dana')).map((r) => r.version)).toEqual([1, 2]);
    expect((await (await recordsUnder(OTHER)).peopleOf()).map((r) => [r.company, r.id, r.version])).toEqual([
      [OTHER, 'emp_dana', 1]
    ]);
  });

  it('THE PEOPLE READ REFUSES A VERSION WITH THE PAYSLIP KEY BESIDE ITS SEAL FOR THAT PERSON ALONE, AND READS EVERYBODY ELSE', () => {
    const now = signedWithItsEntry(sealPerson(dana(), 1, 0, KEY), ADA.signing.secret);
    const old = signedWithItsEntry(
      {
        ...sealPerson(dana({ id: 'emp_old' }), 1, 0, KEY),
        // @ts-expect-error a fact beside the standing is the invalid input
        facts: { status: 'active', wrappingPublicKey: newWrappingKeypair().publicKey }
      },
      ADA.signing.secret
    );
    const answer = { people: [{ filed: toCompanyWire(now) }, { filed: toCompanyWire(old) }] };
    /* RED WHEN: one such version refuses the company's whole list where a run is drawn from. */
    expect(peopleServed(answer, CO).people.map((p) => p.rec.id)).toEqual(['emp_dana']);
    /* The reader that shows the people as one table says it could not read them, naming whom. */
    expect(() => peopleOnTheWire(answer, CO)).toThrow(/person emp_old does not read as a person record/u);
    /* RED WHEN: the person refused is left out unseen, or named without why. */
    expect(peopleServed(answer, CO).refused).toEqual([
      { id: 'emp_old', why: expect.stringMatching(/where the person stands and nothing else beside its seal/u) }
    ]);
    /* A list that is not a list, or a person with no name, is still not read at all. */
    expect(() => peopleServed({}, CO)).toThrow(/did not send the company's people/u);
    expect(() => peopleServed({ people: [{ filed: {} }] }, CO)).toThrow(/not named/u);
  });

  it('A PERSON RECORD IS SEALED UNDER THE PAYROLL KEY, CARRIES ONLY WHERE THE PERSON STANDS AND NO WRAPS, AND SAYS NOTHING ELSE IN PLAIN TEXT', () => {
    const rec = sealPerson(dana(), 1, 0, KEY);
    const wire = (r: SealedCompanyRecord) => () =>
      fromCompanyWire({ ...toCompanyWire(r) }, { company: CO, kind: 'person', id: 'emp_dana' });
    expect(wire(rec)).not.toThrow();
    /* RED WHEN: a person record may carry per-reader wraps beside the purpose key it is sealed under. */
    const k = newSymmetricKey();
    expect(wire({ ...rec, wrapped: [{ signerId: 'x', wrapped: wrapKey(k, newWrappingKeypair().publicKey) }] })).toThrow(
      /no wrapped keys/
    );
    /* RED WHEN: a person record without its standing, or with any fact beside it, is taken. */
    expect(wire({ ...rec, facts: undefined })).toThrow(/says where the person stands/);
    // @ts-expect-error a fact beside the standing is the invalid input
    expect(wire({ ...rec, facts: { ...rec.facts, name: 'Dana' } })).toThrow(/says where the person stands/);
    // @ts-expect-error a standing nobody has is the invalid input
    expect(wire({ ...rec, facts: { status: 'hired' } })).toThrow(/says where the person stands/);
    /* RED WHEN: a person record may carry the payslip key beside the seal, where the service reads it. */
    // @ts-expect-error a fact beside the standing is the invalid input
    expect(wire({ ...rec, facts: { status: 'active', wrappingPublicKey: null } })).toThrow(
      /says where the person stands/
    );
    // @ts-expect-error a fact beside the standing is the invalid input
    expect(wire({ ...rec, facts: { status: 'active', wrappingPublicKey: newWrappingKeypair().publicKey } })).toThrow(
      /says where the person stands/
    );
    expect(rec.facts).toEqual({ status: 'pending' });
    /* RED WHEN: another kind may carry plain facts. */
    expect(() =>
      fromCompanyWire(
        toCompanyWire({
          ...rec,
          kind: 'run',
          wrapped: [{ signerId: 'x', wrapped: wrapKey(k, newWrappingKeypair().publicKey) }]
        }),
        { company: CO, kind: 'run', id: 'emp_dana' }
      )
    ).toThrow(/carries no plain facts/);
    /* The seal is the payroll key's, as a payroll entry always was. */
    expect(openPerson(rec, KEY).name).toBe('Dana Whitfield');
    expect(() => openPerson(rec, OTHER_KEY)).toThrow(/will not open/);
  });

  /** A device's judge of the company's people: `named` are the entries it holds besides every version Ada's seat filed, each entered by its own filer. */
  const personJudge = (
    named: readonly { readonly entry: ReturnType<typeof companyRecordEntry>; readonly signingSecret: string }[] = []
  ) => {
    const holders = async () => ({
      committee: [ADA.committeeKey, BO.committeeKey],
      threshold: 1,
      seats: [ADA.seat, BO.seat],
      approvals: 1,
      adoptedVaults: [],
      vaultThresholds: [],
      policyBar: null,
      seatBar: 1,
      founding: ADA.seat,
      foundingCommittee: [ADA.committeeKey],
      account: ADDRESS
    });
    const attested = async () =>
      [ADA, BO].map((s) => ({
        committeeKey: s.committeeKey,
        statement: signRecordsKey(
          identityFromSecret(new Uint8Array(32).fill(s.n)),
          LABEL,
          ADDRESS,
          new Uint8Array(32).fill(s.n + 100),
          s.seat
        )
      }));
    return directoryJudge({
      accountId: CO,
      label: LABEL,
      viewingKey: KEY,
      holders,
      attested,
      filings: async () =>
        store()
          .at(await membersScope('ada', CO))
          .read((r) => r.directoryFilingsOf()),
      leaves: leavesOfTheContract,
      retiredOnChain: noRetirementOnChain,
      /* Every version Ada's seat filed, entered by her seat; nothing anchored yet. Each is judged by the directory this device reads. */
      anchored: async (directory) =>
        heldEntering(
          CO,
          [
            ...(await (await recordsUnder(CO)).versions('person', 'emp_dana'))
              .filter((r) => r.filedBy?.publicKey === ADA.signing.publicKey)
              .map((r) => ({ entry: companyRecordEntry(r), signingSecret: ADA.signing.secret })),
            ...named
          ],
          undefined,
          directory
        )
    });
  };

  it('AN ENTRY FOR A PERSON FROM A SEAT NO DEVICE BELIEVES IS NOT THE COMPANY NAMING A VERSION; ONE FROM A SEAT THAT IS BELIEVED IS', async () => {
    const v2 = (await (await recordsUnder(CO)).get('person', 'emp_dana'))!;
    const next = (body: string): SealedCompanyRecord => ({
      ...v2,
      version: v2.version + 1,
      sealed: { ...v2.sealed, body }
    });
    /* Bo's claim carries no invitation from a seat the directory holds, so no device believes his seat; the service serves nothing past version 2. */
    const byBo = [{ entry: companyRecordEntry(next('bo')), signingSecret: BO.signing.secret }];
    /* RED WHEN: the entries a device holds are judged by a directory that makes every filer a believed, seated admin, so an entry of a seat nobody believes counts as the company naming a version the service withheld. */
    expect(
      (await new HttpCompanyRecordStore(
        CO,
        storeReachOver(viewedSend('ada'), CO),
        ADA.signing.secret,
        personJudge(byBo)
      ).get('person', 'emp_dana'))!.version
    ).toBe(2);
    /* RED WHEN: Ada's seat, an admin who may file a person, naming a version the service does not give is read as the newest. */
    const byAda = [{ entry: companyRecordEntry(next('ada')), signingSecret: ADA.signing.secret }];
    await expect(
      new HttpCompanyRecordStore(CO, storeReachOver(viewedSend('ada'), CO), ADA.signing.secret, personJudge(byAda)).get(
        'person',
        'emp_dana'
      )
    ).rejects.toThrow(/a newer version of it is in the company's records and the service did not give it/u);
  });

  it('THE DEVICE BELIEVES A PERSON A SEAT IT BELIEVES FILED, AND NOT ONE THE SERVICE WROTE', async () => {
    const judge = personJudge();
    /* A device reads the company through one view for one step, so a read after the service changed is a new step's: a new store over a new view. */
    const deviceAtAStep = () =>
      new HttpCompanyRecordStore(CO, storeReachOver(viewedSend('ada'), CO), ADA.signing.secret, judge);
    expect((await deviceAtAStep().get('person', 'emp_dana'))!.version).toBe(2);
    /* The service writes a version with no seat's signature. */
    const { filedBy: _signature, ...unsigned } = (await (await recordsUnder(CO)).get('person', 'emp_dana'))!;
    await (await recordsUnder(CO)).put({ ...unsigned, version: 3, facts: { ...unsigned.facts!, status: 'leaver' } });
    /* RED WHEN: a person version no seat signed is believed because the service served it. */
    await expect(deviceAtAStep().get('person', 'emp_dana')).rejects.toBeInstanceOf(FilingNotBelieved);
    /* The service answers that it holds no version of Dana, and no list of her versions, while her seat's entries name two. */
    const withholding: WireSend = async (path, init) =>
      path.includes('emp_dana')
        ? {
            status: 200,
            body: path.endsWith('/versions') ? { versions: [] } : { kind: 'person', id: 'emp_dana', filed: null }
          }
        : sendAs('ada')(path, init);
    const withheld = new HttpCompanyRecordStore(
      CO,
      storeReachOver(readRoutesOverSend(withholding, { directory: true, newest: 'none-entered' }), CO),
      ADA.signing.secret,
      judge
    );
    /* RED WHEN: a person the company's records name, answered as never filed, is read as absent. */
    await expect(withheld.get('person', 'emp_dana')).rejects.toBeInstanceOf(RecordWithheld);
    await expect(withheld.versions('person', 'emp_dana')).rejects.toThrow(
      /name version 2 of it and the service did not give it/u
    );
    /* RED WHEN: a person nothing names is refused as withheld - a record never filed could never be read. */
    const nobody: WireSend = async (path) => ({
      status: 200,
      body: path.endsWith('/versions') ? { versions: [] } : { kind: 'person', id: 'emp_nobody', filed: null }
    });
    await expect(
      new HttpCompanyRecordStore(
        CO,
        storeReachOver(readRoutesOverSend(nobody, { directory: 'empty', newest: 'none-entered' }), CO),
        ADA.signing.secret,
        judge
      ).get('person', 'emp_nobody')
    ).resolves.toBeNull();
    await expect(
      new HttpCompanyRecordStore(
        CO,
        storeReachOver(readRoutesOverSend(nobody, { directory: 'empty', newest: 'none-entered' }), CO),
        ADA.signing.secret,
        judge
      ).versions('person', 'emp_nobody')
    ).resolves.toEqual([]);
  });
});
