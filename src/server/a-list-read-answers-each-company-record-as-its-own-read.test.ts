/**
 * A list read of a company's records answers each record exactly as reading that record alone does, in the order asked.
 * Anything it refuses, it refuses whole, before any record is read.
 */

import express from 'express';
import { FOUNDING_KEY_EPOCH, stateRecordId } from 'vaults-core/core/founding-state.js';
import { ROSTER_ID } from 'vaults-core/core/roster-record.js';
import type { SealedAccount } from 'vaults-core/core/types.js';
import { type CompanyRecordKind, type SealedCompanyRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import { aSealedAccount } from 'vaults-core/testing/a-sealed-account-of-members.js';
import { bodyField, bodyList } from 'vaults-core/testing/answer-body.js';
import { portOf } from 'vaults-core/testing/port-of.js';
import { wrappedForTheDatabase } from 'vaults-web-shared/testing/sealed-records.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { partVersionsOf } from '../db/postgres-store.js';
import type { PostgresCompanyRecords } from '../db/vault-records.js';
import { aDatabaseForThisFile } from '../testing/fresh-store.js';
import { aCompanyMade } from '../testing/scopes-through-their-checks.js';
import { signedInByTheTestHeader } from '../testing/signed-in-here.js';
import { companyRecordsRoutes } from './company-records-route.js';
import { READ_AT_ONCE } from './read-at-once.js';
import { type AccountWithReaders, companyCheck } from './readers-route.js';

const CO = 'acc_list';
const OTHER = 'acc_list_other';

/* A version as a seat's device files it: sealed bytes this service cannot open, with the keys the database keeps for its kind. */
const version = (company: string, kind: CompanyRecordKind, id: string, v: number): SealedCompanyRecord => ({
  company,
  kind,
  id,
  version: v,
  keyEpoch: 0,
  sealed: { iv: '0a'.repeat(12), tag: '', body: '0b'.repeat(v) },
  wrapped: wrappedForTheDatabase(kind, 'seat')
});

const accountOf = (id: string, members: string[], readers?: AccountWithReaders['readers']): AccountWithReaders =>
  ({
    id,
    createdAt: 'now',
    keyEpoch: 0,
    threshold: 1,
    signerCount: 1,
    memberUserIds: members,
    pendingSigners: [],
    wrappedKeys: [],
    inboxPublicKey: '00'.repeat(32),
    sealedRoster: { iv: '', tag: '', body: '' },
    sealedPolicy: { iv: '', tag: '', body: '' },
    ...(readers === undefined ? {} : { readers })
  }) as SealedAccount as AccountWithReaders;

const accounts = new Map<string, AccountWithReaders>([
  /* Rita reads the company under a grant of its runs; the roster and the grants every reader reads. */
  [CO, accountOf(CO, ['ada'], { sequence: 1, userIds: ['rita'], kinds: { rita: ['grants', 'roster', 'run'] } })],
  [OTHER, accountOf(OTHER, ['bob'])]
]);

const db = aDatabaseForThisFile();
/** The company's records as the service keeps them, on this file's database. */
const kept = (): PostgresCompanyRecords => db().records;
/* How many records were read, so a refusal can be shown to read nothing. */
let reads = 0;
const counting =
  <A extends unknown[], R>(f: (...a: A) => R) =>
  (...a: A): R => {
    reads += 1;
    return f(...a);
  };
const counted: Pick<PostgresCompanyRecords, 'under' | 'readsUnder'> = {
  under: (scope) => kept().under(scope),
  readsUnder: (scope) => {
    const u = kept().readsUnder(scope);
    return {
      get: counting(u.get),
      versions: counting(u.versions),
      at: counting(u.at),
      readEach: counting(u.readEach)
    };
  }
};

let base = '';
let server: ReturnType<express.Express['listen']>;

beforeAll(async () => {
  const scopes = {
    [CO]: await aCompanyMade(db().store, aSealedAccount(CO, ['ada'])),
    [OTHER]: await aCompanyMade(db().store, aSealedAccount(OTHER, ['bob']))
  };
  const company = db().store.at(scopes[CO]);
  const readers = partVersionsOf((await company.read((r) => r.getAccount()))!).readers;
  await company.write((ops) => ops.writeReaders(accounts.get(CO)!.readers!, readers));
  for (const rec of [
    version(CO, 'policy', 'p1', 1),
    version(CO, 'policy', 'p1', 2),
    version(CO, 'run', 'r1', 1),
    version(CO, 'vendor', 'v1', 1),
    version(CO, 'vendor', 'v1', 2),
    version(CO, 'vendor', 'v1', 3),
    version(OTHER, 'run', 'r1', 1)
  ])
    await kept()
      .under(scopes[rec.company === CO ? CO : OTHER])
      .put(rec);
  const app = express();
  const signedIn = signedInByTheTestHeader(() => db().sql);
  const member = companyCheck;
  app.use(
    companyRecordsRoutes({
      signedIn,
      member,
      records: counted,
      store: db().store,
      directoryOf: async () => {
        throw new Error('a read asks nothing of the directory');
      }
    })
  );
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  base = `http://127.0.0.1:${portOf(server)}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const as = async (person: string | null, path: string, body?: unknown) => {
  const r = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: { 'content-type': 'application/json', ...(person ? { 'x-test-person': person } : {}) }
  });
  const answered: unknown = await r.json();
  return { status: r.status, body: answered };
};
const readList = (person: string | null, records: unknown[], company = CO) =>
  as(person, `/api/accounts/${company}/records/read`, { records });

describe("a list read of the company's records", () => {
  it('answers each of three records exactly as reading that record alone answers it, in the order asked', async () => {
    /* RED WHEN: a record in the list is answered other than as its own read answers it, or the answers come in another order. */
    const asked = [
      { kind: 'vendor', id: 'v1' },
      { kind: 'policy', id: 'p1' },
      { kind: 'run', id: 'r1' }
    ];
    const alone = await Promise.all(
      asked.map(async (r) => (await as('ada', `/api/accounts/${CO}/records/${r.kind}/${r.id}`)).body)
    );
    reads = 0;
    const listed = await readList('ada', [...asked, { ...asked[0], every: true }]);
    expect(listed.status).toBe(200);
    /* RED WHEN: the list is read a record at a time, each its own transaction, not in one read of the company. */
    expect(reads).toBe(1);
    expect(bodyList(listed.body, 'records').slice(0, 3)).toEqual(alone);
    expect(bodyField(bodyField(alone[0], 'filed'), 'version')).toBe(3);
    expect(bodyField(bodyList(listed.body, 'records')[3], 'versions')).toHaveLength(3);
  });

  it('answers every version of a record, when asked for every one, exactly as reading its versions alone answers them', async () => {
    /* RED WHEN: a record asked for with every version is answered with its newest only, or with versions its own read does not answer. */
    const versions = (await as('ada', `/api/accounts/${CO}/records/vendor/v1/versions`)).body;
    const newest = (await as('ada', `/api/accounts/${CO}/records/policy/p1`)).body;
    const listed = await readList('ada', [
      { kind: 'vendor', id: 'v1', every: true },
      { kind: 'policy', id: 'p1', every: false }
    ]);
    expect(listed.status).toBe(200);
    expect(bodyField(listed.body, 'records')).toEqual([versions, newest]);
    expect(bodyList(versions, 'versions')).toHaveLength(3);
  });

  it('answers a record never filed in its place as its own read answers it, and still reads the rest', async () => {
    /* RED WHEN: a record never filed fails the whole list, or is answered other than as its own read answers it. */
    const missing = (await as('ada', `/api/accounts/${CO}/records/vendor/nobody`)).body;
    const missingEvery = (await as('ada', `/api/accounts/${CO}/records/vendor/nobody/versions`)).body;
    const listed = await readList('ada', [
      { kind: 'run', id: 'r1' },
      { kind: 'vendor', id: 'nobody' },
      { kind: 'vendor', id: 'nobody', every: true }
    ]);
    expect(listed.status).toBe(200);
    expect(missing).toEqual({ kind: 'vendor', id: 'nobody', filed: null });
    expect(bodyList(listed.body, 'records').slice(1)).toEqual([missing, missingEvery]);
  });

  it('refuses a list of more records than one read holds, or of none, whole, and reads nothing', async () => {
    /* RED WHEN: a list longer than the bound, or an empty one, is read rather than refused before any record is read. */
    reads = 0;
    const tooMany = await readList(
      'ada',
      Array.from({ length: READ_AT_ONCE + 1 }, (_, i) => ({ kind: 'run', id: `r${i}` }))
    );
    const none = await readList('ada', []);
    expect(tooMany.status).toBe(400);
    expect(none.status).toBe(400);
    expect(reads).toBe(0);
    expect(READ_AT_ONCE).toBe(256);
    const most = await readList(
      'ada',
      Array.from({ length: READ_AT_ONCE }, (_, i) => ({ kind: 'run', id: `r${i}` }))
    );
    expect(most.status).toBe(200);
  });

  it('refuses a list naming a record that is not one the company keeps, whole, and reads nothing', async () => {
    /* RED WHEN: a list with one entry of a kind the company does not keep is read in part rather than refused. */
    reads = 0;
    const listed = await readList('ada', [
      { kind: 'run', id: 'r1' },
      { kind: 'not-a-kind', id: 'x' }
    ]);
    expect(listed.status).toBe(400);
    expect(reads).toBe(0);
  });

  it("serves nobody signed out, and a person who is not the company's member nothing", async () => {
    /* RED WHEN: someone signed out, or a member of another company only, is served this company's records. */
    reads = 0;
    expect((await readList(null, [{ kind: 'run', id: 'r1' }])).status).toBe(401);
    expect((await readList('bob', [{ kind: 'run', id: 'r1' }])).status).toBe(404);
    expect(reads).toBe(0);
  });

  it('serves a reader of the company only the kinds its grant reads, and refuses a list with one record beyond them whole', async () => {
    /* RED WHEN: a reader is served a record of a kind its grant does not read, or a list with one is read in part. */
    const runs = await readList('rita', [
      { kind: 'run', id: 'r1' },
      { kind: 'roster', id: ROSTER_ID, every: true }
    ]);
    expect(runs.status).toBe(200);
    /* RED WHEN: a reader is served a record of its kinds other than as a member of the company reads it. */
    const r1 = `/api/accounts/${CO}/records/run/r1`;
    for (const path of [r1, `${r1}/versions`, `${r1}/1`]) {
      expect((await as('rita', path)).body).toEqual((await as('ada', path)).body);
    }
    expect(bodyList(runs.body, 'records')[0]).toEqual((await as('ada', r1)).body);
    expect(bodyField(bodyField((await as('rita', r1)).body, 'filed'), 'version')).toBe(1);
    reads = 0;
    const beyond = await readList('rita', [
      { kind: 'run', id: 'r1' },
      { kind: 'policy', id: 'p1' }
    ]);
    expect(beyond.status).toBe(403);
    expect(bodyField(beyond.body, 'refused')).toBe('not-a-kind-read');
    expect(reads).toBe(0);
  });

  it("refuses a reader the company's founding state, which reading that record alone refuses it too", async () => {
    /* RED WHEN: the list serves a reader a record its own read would refuse that reader. */
    const founding = stateRecordId(FOUNDING_KEY_EPOCH);
    expect((await as('rita', `/api/accounts/${CO}/records/state/${founding}`)).status).toBe(404);
    reads = 0;
    expect((await readList('rita', [{ kind: 'state', id: founding }])).status).toBe(403);
    expect(reads).toBe(0);
  });
});
