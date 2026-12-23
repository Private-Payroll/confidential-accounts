/**
 * A reader of a company sees only the manifest entries of the kinds its grant reads, through the member gate; the directory and the founding records stay readable.
 * A member's answers do not change. Over real HTTP, on the real manifest routes and a store holding one anchored header.
 */

import express from 'express';
import { type Hex, newSigningKeypair } from 'vaults-core/core/crypto.js';
import { kindsAReaderFetches } from 'vaults-core/midnight/grants-record.js';
import { type ManifestEntry, type ManifestEntryBody, signManifestEntry } from 'vaults-core/midnight/record-manifest.js';
import { EMPTY_ROOT, GENESIS, nextTreeHeader, provenRefusal, treeKeyOf } from 'vaults-core/midnight/record-tree.js';
import { DIRECTORY, FOUNDING_RECORDS } from 'vaults-core/midnight/records-held.js';
import { aSealedAccount } from 'vaults-core/testing/a-sealed-account-of-members.js';
import { bodyField, bodyList } from 'vaults-core/testing/answer-body.js';
import { portOf } from 'vaults-core/testing/port-of.js';
import { serviceSource } from 'vaults-web-shared/records-source.js';
import { tagInATest } from 'vaults-web-shared/testing/record-tree-double.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { partVersionsOf } from '../db/postgres-store.js';
import { aDatabaseForThisFile } from '../testing/fresh-store.js';
import { aCompanyMade } from '../testing/scopes-through-their-checks.js';
import { signedInByTheTestHeader } from '../testing/signed-in-here.js';
import { type AccountWithReaders, companyCheck, type ReadersKept } from './readers-route.js';
import { recordManifestRoutes } from './record-manifest-route.js';

const CO = 'acc_reader_manifest';
const SEAT = newSigningKeypair();
const entry = (store: ManifestEntryBody['store'], kind: string, id: string, n: number): ManifestEntry =>
  signManifestEntry(
    CO,
    { store, kind, id, version: 1, digest: n.toString(16).padStart(2, '0').repeat(32) },
    SEAT.secret
  );
/* What the header anchors: the directory and the records the company was founded with. */
const ANCHORED = [DIRECTORY, ...FOUNDING_RECORDS].map((r, i) => entry(r.store, r.kind, r.id, i + 1));
/* What waits to be anchored: one record a reader of grants and roster may read, and one of each kind it may not. */
const WAITING = [
  entry('company', 'grants', 'grants', 11),
  entry('company', 'person', 'emp_waiting', 12),
  entry('run', 'run', 'run_waiting01', 13),
  entry('proposal', 'proposal', 'prp_waiting01', 14)
];
const PERSON = { store: 'company', kind: 'person', id: 'emp_waiting' } as const;
const RUN = { store: 'run', kind: 'run', id: 'run_waiting01' } as const;
const PROPOSAL = { store: 'proposal', kind: 'proposal', id: 'prp_waiting01' } as const;
/* The remedy a refusal names only when some purpose a reader can be granted reads the kind asked. */
const GRANT_A_PURPOSE = /signers grant a purpose/u;

const db = aDatabaseForThisFile();
const store = () => db().store;
const READERS: ReadersKept = {
  sequence: 1,
  userIds: ['abe', 'mia', 'rhea'],
  kinds: {
    rhea: ['grants', 'roster'],
    abe: kindsAReaderFetches(['payroll', 'proposals', 'people']),
    mia: ['grants', 'roster']
  }
};
const account: AccountWithReaders = { ...aSealedAccount(CO, ['ada', 'mia']), readers: READERS };
let root: Hex = EMPTY_ROOT;
let base = '';
let server: ReturnType<express.Express['listen']>;

beforeAll(async () => {
  /* The company's own rows, which its manifest is kept under. */
  const company = store().at(
    await aCompanyMade(store(), {
      id: CO,
      createdAt: 'now',
      keyEpoch: 0,
      signerCount: 1,
      memberUserIds: account.memberUserIds,
      pendingSigners: [],
      wrappedKeys: [],
      inboxPublicKey: '00'.repeat(32),
      sealedPolicy: { iv: '', tag: '', body: '' },
      companyLabel: null
    })
  );
  expect(await company.write((ops) => ops.enterInManifest(ANCHORED))).toBeNull();
  const made = nextTreeHeader(
    {
      company: CO,
      before: GENESIS,
      entries: ANCHORED,
      current: new Map(ANCHORED.map((e) => [treeKeyOf(e), null])),
      proof: { siblings: [] },
      priorChain: () => undefined,
      held: { approvals: 1, signerRoot: 'ab'.repeat(32) as Hex, signers: ['cd'.repeat(32) as Hex] },
      at: '2026-11-12T00:00:00.000Z',
      tag: tagInATest(SEAT.secret)
    },
    SEAT.secret
  )!;
  expect(await company.write((ops) => ops.fileTreeHeader(made.header, ANCHORED))).toBeNull();
  root = made.header.root;
  expect(await company.write((ops) => ops.enterInManifest(WAITING))).toBeNull();
  const app = express();
  await company.write(async (ops) => ops.writeReaders(READERS, partVersionsOf((await ops.getAccount())!).readers));
  const signedIn = signedInByTheTestHeader(() => db().sql);
  const member = companyCheck;
  app.use(
    recordManifestRoutes({
      signedIn,
      member,
      store: store(),
      directoryOf: async () => {
        throw new Error('not read here');
      },
      filedAs: async () => null
    })
  );
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  base = `http://127.0.0.1:${portOf(server)}`;
});
afterAll(async () => {
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
});

const as = async (
  person: string,
  method: string,
  path: string,
  body?: unknown
): Promise<{ status: number; body: unknown }> => {
  const r = await fetch(`${base}/api/accounts/${CO}/manifest${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-test-person': person },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const answered: unknown = await r.json();
  return { status: r.status, body: answered };
};
/** The kinds of the entries waiting at the root a person's device holds, as the service serves them. */
const kindsOf = (body: unknown) => bodyList(body, 'entries').map((e) => bodyField(e, 'kind'));
const pending = async (person: string) => kindsOf((await as(person, 'GET', `/tree/pending?root=${root}`)).body);
/** The manifest as `person`'s own device asks it, through the library's reader of the service's answers. */
const deviceOf = (person: string) =>
  serviceSource(async (path, init) => {
    const r = await fetch(base + path, {
      method: init?.method ?? 'GET',
      headers: { 'content-type': 'application/json', 'x-test-person': person },
      ...(init?.body === undefined || init.body === null ? {} : { body: init.body })
    });
    const answered: unknown = await r.json();
    if (!r.ok) throw new Error(`the service refused with ${r.status}: ${String(bodyField(answered, 'error'))}`);
    return answered;
  }, CO);
const proofs = (person: string, records: readonly object[], kinds: readonly object[] = []) =>
  as(person, 'POST', '/tree/proofs', { root, records, kinds });
const newest = (person: string, records: readonly object[]) => as(person, 'POST', '/newest', { records });

describe("A READER OF GRANTS AND ROSTER, ASKING THE COMPANY'S MANIFEST", () => {
  it('is served no waiting entry of a person, a run or a proposal, and is still served the waiting grants', async () => {
    /* RED WHEN: a reader is served the entries waiting of kinds its grant does not read - who is paid and what is proposed, seen. */
    expect(await pending('rhea')).toEqual(['grants']);
  });

  it('is served, among the entries waiting since the company was founded, the directory and the founding records, as their proofs are', async () => {
    const since = kindsOf((await as('rhea', 'GET', `/tree/pending?root=${EMPTY_ROOT}`)).body);
    /* RED WHEN: the entries waiting at the company's founding are served to a reader by the body's rule, so a reader whose grant does not read the state is not given the founding state its wallet judges the roster by. */
    expect(since).toEqual(expect.arrayContaining([...ANCHORED.map((e) => e.kind), 'grants']));
    expect(since).not.toContain('person');
  });

  it('is refused proofs of a person record, or of every person record, and told what clears it', async () => {
    /* RED WHEN: a reader is proven a person record's leaf - its digest, version and filer - which its grant does not read. */
    const one = await proofs('rhea', [PERSON]);
    expect(one.status).toBe(403);
    expect(one.body).toMatchObject({
      refused: 'not-a-kind-read',
      error: expect.stringMatching(/grant[\s\S]*signers/u)
    });
    /* RED WHEN: a reader asking a whole kind is served every leaf of a kind its grant does not read. */
    expect((await proofs('rhea', [], [{ store: 'company', kind: 'person' }])).status).toBe(403);
    expect((await proofs('rhea', [RUN])).status).toBe(403);
    expect((await proofs('rhea', [], [{ store: 'vault', kind: 'pool' }])).status).toBe(403);
    /* RED WHEN: a reader asking every state record is served them because the founding state is readable by name. */
    expect((await proofs('rhea', [], [{ store: 'company', kind: 'state' }])).status).toBe(403);
  });

  it('is told the signers can grant a purpose only for a kind some purpose reads, and otherwise only to ask for its own kinds', async () => {
    /* RED WHEN: a reader refused a person record is not told the signers can grant the purpose that reads it. */
    expect(bodyField((await proofs('rhea', [PERSON])).body, 'error')).toMatch(GRANT_A_PURPOSE);
    for (const asked of [
      { store: 'vault', kind: 'pool', id: 'ab'.repeat(32) },
      { store: 'company', kind: 'state', id: 'state_later' },
      { store: 'run', kind: 'person', id: 'run_waiting01' }
    ]) {
      const refused = (await proofs('rhea', [asked])).body;
      /* RED WHEN: a reader is sent to ask the signers for a grant no purpose gives - a vault record, a later state, a mismatched kind. */
      expect(bodyField(refused, 'error')).not.toMatch(GRANT_A_PURPOSE);
      expect(refused).toMatchObject({
        refused: 'not-a-kind-read',
        error: expect.stringMatching(/Ask only for the kinds the grant names/u)
      });
    }
    expect(bodyField((await proofs('rhea', [], [{ store: 'company', kind: 'state' }])).body, 'error')).not.toMatch(
      GRANT_A_PURPOSE
    );
  });

  it('is refused the newest version entered of a person record, a run or a proposal', async () => {
    /* RED WHEN: a reader learns how far a person record, a run or a proposal it may not read has been changed. */
    for (const r of [PERSON, RUN, PROPOSAL]) {
      expect((await newest('rhea', [r])).status).toBe(403);
    }
    expect((await newest('rhea', [{ store: 'company', kind: 'grants', id: 'grants' }])).body).toEqual({
      versions: [1]
    });
  });

  it('is still proven the directory and the records the company was founded with, which its wallet judges the roster by', async () => {
    const asked = [DIRECTORY, ...FOUNDING_RECORDS].map((r) => ({ store: r.store, kind: r.kind, id: r.id }));
    /* RED WHEN: a reader's own wallet cannot prove the directory or the founding records, so it can never take its read keys. */
    const given = await deviceOf('rhea').proofs({
      root,
      records: asked,
      kinds: [{ store: 'company', kind: 'grants' }]
    });
    if (given === null) throw new Error('the service keeps no tree at the root the reader holds');
    const leaves = given.records;
    expect(leaves.map((l) => l?.kind)).toEqual(asked.map((r) => r.kind));
    expect(
      provenRefusal(
        root,
        {
          records: asked.map((name, i) => ({ name, leaf: leaves[i] ?? null })),
          kinds: [{ kind: { store: 'company', kind: 'grants' }, leaves: given.kinds[0] ?? [] }]
        },
        given.proof
      )
    ).toBeNull();
  });
});

describe('A READER WHOSE GRANT READS PAYROLL, PROPOSALS AND PEOPLE', () => {
  it('is served its waiting run, proposal and person entries, proven them by name and by kind, and told their newest versions', async () => {
    /* RED WHEN: a payroll, proposals or people reader is cut off from the entries its grant reads, and its device's reads stall. */
    expect((await pending('abe')).sort()).toEqual(['grants', 'person', 'proposal', 'run']);
    const given = await proofs(
      'abe',
      [PERSON, RUN, PROPOSAL],
      [
        { store: 'run', kind: 'run' },
        { store: 'company', kind: 'person' }
      ]
    );
    /* RED WHEN: such a reader is refused the proofs of a run, a proposal or a person record its grant reads. */
    expect(given.status).toBe(200);
    expect((await newest('abe', [PERSON, RUN, PROPOSAL])).body).toEqual({ versions: [1, 1, 1] });
  });
});

describe('A MEMBER, ASKING THE SAME', () => {
  it('is served everything a member is when the company also names them a reader', async () => {
    /* RED WHEN: a member whom the readers also name is narrowed to the reader's kinds. */
    expect((await pending('mia')).sort()).toEqual(['grants', 'person', 'proposal', 'run']);
    expect((await proofs('mia', [PERSON], [{ store: 'company', kind: 'state' }])).status).toBe(200);
    expect((await newest('mia', [PERSON, RUN])).body).toEqual({ versions: [1, 1] });
  });

  it('is served every waiting entry, every proof and every newest version, as before', async () => {
    /* RED WHEN: the gate for readers narrows what a member of the company is served. */
    expect((await pending('ada')).sort()).toEqual(['grants', 'person', 'proposal', 'run']);
    expect(
      (
        await proofs(
          'ada',
          [PERSON],
          [
            { store: 'company', kind: 'person' },
            { store: 'company', kind: 'state' }
          ]
        )
      ).status
    ).toBe(200);
    expect((await newest('ada', [PERSON, RUN])).body).toEqual({ versions: [1, 1] });
  });
});
