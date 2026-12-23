/* The company's manifest on the service, over real HTTP: an entry kept only for the seat that signed it, as the next
   version of its record; a header kept only signed by its poster and following one kept: the honest server's own checks. */
import { type Hex, newSigningKeypair } from 'vaults-core/core/crypto.js';
import { isManifestEntry } from 'vaults-core/core/filings-checked.js';
import { signProposalFiling } from 'vaults-core/core/proposal-filing.js';
import { type RunToFile, signRunFiling } from 'vaults-core/core/run-filing.js';
import type { SealedProposal } from 'vaults-core/core/types.js';
import {
  type BatchHolders,
  directoryEntry,
  entryIdOf,
  type ManifestEntry,
  type ManifestEntryBody,
  proposalEntry,
  runEntry,
  signManifestEntry
} from 'vaults-core/midnight/record-manifest.js';
import {
  checkedAfter,
  type CheckedHead,
  EMPTY_ROOT,
  GENESIS,
  HEADERS_AT_ONCE,
  headStepOf,
  pendingAt as pendingIn,
  provenRefusal,
  signTreeHeader,
  type TreeHeader
} from 'vaults-core/midnight/record-tree.js';
import type { ProofsAsk } from 'vaults-core/midnight/record-tree-kept.js';
import { aSealedAccount } from 'vaults-core/testing/a-sealed-account-of-members.js';
import { bodyList } from 'vaults-core/testing/answer-body.js';
import { treeHeaderHere } from 'vaults-web-shared/records-anchored-here.js';
import { serviceSource, treeServiceOf } from 'vaults-web-shared/records-source.js';
import { headsByTheAccount, nextHeaderOver, tagInATest } from 'vaults-web-shared/testing/record-tree-double.js';
import { describe, expect, it } from 'vitest';

import type { CompanyReadsAt, CompanyWritesAt } from '../db/company-at.js';
import { freshStore } from '../testing/fresh-store.js';
import { aCompanyMade } from '../testing/scopes-through-their-checks.js';
import {
  acmeChain,
  aCompanyOfTwoSeats,
  ADA,
  apiAs,
  aRecordFiledBy,
  BO,
  CO,
  entriesHeld,
  EVE,
  fileDatabaseOwner,
  headersHeld,
  keptNow,
  readCompany,
  scopeOf,
  sendAs,
  store
} from './a-company-of-two-seats.test-support.js';

aCompanyOfTwoSeats();

const person = (id: string, version: number, digest = 'a1'): ManifestEntryBody => ({
  store: 'company',
  kind: 'person',
  id,
  version,
  digest: digest.repeat(32)
});
const enter = (as: string, entries: readonly unknown[], company = CO) =>
  sendAs(as)(`/api/accounts/${company}/manifest/entries`, { method: 'POST', body: JSON.stringify({ entries }) });
const byAda = (e: ManifestEntryBody) => signManifestEntry(CO, e, ADA.signingSecret as Hex);
/** An entry of Acme's records the service served, read as one; anything else fails the test. */
const entryOf = (e: unknown): ManifestEntry => {
  if (!isManifestEntry(CO, e)) throw new Error('the service served something that is no entry of the company');
  return e;
};
/** Every entry an answer of the service carries. */
const entriesServed = (body: unknown): ManifestEntry[] => bodyList(body, 'entries').map(entryOf);
const pendingAt = (root: string) =>
  sendAs('ada')(`/api/accounts/${CO}/manifest/tree/pending?root=${root}`, { method: 'GET' });
/** A key no seat of the company holds. */
const STRANGER = newSigningKeypair();

/** Who held the account as a batch below was judged: the service keeps a header whatever it names, and only a device's check asks. */
const HELD: BatchHolders = { approvals: 1, signerRoot: 'ab'.repeat(32) as Hex, signers: ['cd'.repeat(32) as Hex] };

/** A fresh store holding the company `id` made through the check, read and written in the scope it hands back. */
const aCompanyKept = async (id: string): Promise<Pick<CompanyWritesAt, 'read' | 'write'>> => {
  const fresh = await freshStore();
  return fresh.at(await aCompanyMade(fresh, aSealedAccount(id, [])));
};

describe('ENTERING A FILING', () => {
  it('keeps the next version of a record for the seat that signed it, and answers one sent again as entered, keeping it once', async () => {
    const first = byAda(await aRecordFiledBy(ADA, 'emp_manifest1'));
    expect((await enter('ada', [first])).status).toBe(201);
    /* RED WHEN: an entry sent again is refused - a filer whose answer was lost could never enter its filing. */
    expect((await enter('ada', [first])).status).toBe(201);
    /* RED WHEN: an entry sent again is kept twice. */
    expect((await entriesHeld(CO)).filter((e) => e.id === 'emp_manifest1')).toHaveLength(1);
  });

  it('refuses a version no newer than one entered, or a second entry at a version already entered, and keeps nothing of the request', async () => {
    const one = byAda(await aRecordFiledBy(ADA, 'emp_manifest2'));
    await aRecordFiledBy(ADA, 'emp_manifest2');
    const three = byAda(await aRecordFiledBy(ADA, 'emp_manifest2'));
    const held = (await entriesHeld(CO)).length;
    /* RED WHEN: an older version is entered after a newer one - a service could put a stale version last in the tail. */
    expect((await enter('ada', [three, one])).body).toMatchObject({ refused: 'superseded' });
    expect((await entriesHeld(CO)).length).toBe(held);
    /* RED WHEN: a version past a gap is refused - a record filed before its company kept entries could never be entered again. */
    expect((await enter('ada', [three])).status).toBe(201);
    /* RED WHEN: a late entry below a version already entered is told to file again, which can never work, not that it was superseded. */
    expect((await enter('ada', [one])).body).toMatchObject({
      refused: 'superseded',
      error: expect.stringMatching(
        /version 1 of company record .* was superseded: version 3 of it is already in the company's records/u
      )
    });
    expect(JSON.stringify((await enter('ada', [one])).body)).not.toMatch(/file it again/u);
    /* RED WHEN: a second entry with other bytes at a version already entered is kept - two "newest" versions of one record. */
    expect(
      await store()
        .at(await scopeOf())
        .write((ops) => ops.enterInManifest([byAda({ ...three, digest: 'b2'.repeat(32) })]))
    ).toMatchObject({
      why: 'not-newer'
    });
    expect((await enter('ada', [byAda({ ...three, digest: 'b2'.repeat(32) })])).body).toMatchObject({
      refused: 'not-the-filed-bytes'
    });
  });

  it("refuses an entry naming bytes the service keeps no signed record of, and one signed by another seat than the record's own filer", async () => {
    /* RED WHEN: an entry is kept for bytes nobody filed - a seat could make the anchor vouch for a record that does not exist. */
    expect((await enter('ada', [byAda(person('emp_manifest_unfiled', 1))])).body).toMatchObject({
      refused: 'not-the-filed-bytes'
    });
    /* Ada files a proposal-kind record; Bo, who may file proposals too, enters it first, signed by his own key. */
    const adas = await aRecordFiledBy(ADA, 'emp_manifest_adas', 'proposal');
    /* RED WHEN: a seat may enter a record another seat filed - it could take the record's version before its filer does. */
    expect((await enter('bo', [signManifestEntry(CO, adas, BO.signingSecret as Hex)])).body).toMatchObject({
      refused: 'not-the-filer'
    });
    expect((await enter('ada', [byAda(adas)])).status).toBe(201);
  });

  it("A PROPOSAL ENTERED FIRST BY ANOTHER SEAT: REFUSED WHETHER IT NAMES THE RAISER'S BYTES OR OTHER ONES, AND THE RAISER'S OWN ENTRY IS KEPT", async () => {
    const filing = signProposalFiling(
      CO,
      {
        id: 'prp_enteredfirst',
        digest: 'd1'.repeat(32) as Hex,
        chainId: 'c1'.repeat(32) as Hex,
        keyEpoch: 0,
        createdAt: '2026-10-09T10:00:00.000Z',
        sealed: { iv: 'aa', tag: 'bb', body: 'cc' }
      },
      ADA.signingSecret as Hex
    );
    await keptNow.proposal({
      id: filing.id,
      accountId: CO,
      status: 'open',
      createdAt: filing.createdAt,
      digest: filing.digest,
      chainId: filing.chainId,
      approvalCount: 0,
      keyEpoch: 0,
      sealed: filing.sealed,
      filedBy: filing.filedBy
    } as SealedProposal);
    const raised = proposalEntry(CO, filing);
    /* RED WHEN: an approver who sees a proposal before its raiser enters it may take its only version with the raiser's bytes. */
    expect((await enter('bo', [signManifestEntry(CO, raised, BO.signingSecret as Hex)])).body).toMatchObject({
      refused: 'not-the-filer'
    });
    /* RED WHEN: an approver may take its only version with bytes of his own - the raiser's proposal could never be anchored. */
    expect(
      (await enter('bo', [signManifestEntry(CO, { ...raised, digest: 'b0'.repeat(32) }, BO.signingSecret as Hex)])).body
    ).toMatchObject({ refused: 'not-the-filed-bytes' });
    expect((await enter('ada', [byAda(raised)])).status).toBe(201);
  });

  it('A RUN ROLLED BACK: ITS NEWEST VERSION ENTERED AS THE BYTES OF AN OLDER ONE IS REFUSED, THOUGH THE SERVICE KEEPS THOSE BYTES AGAIN', async () => {
    const run: RunToFile = {
      id: 'run_rolledback01',
      accountId: CO,
      period: '2026-09',
      status: 'draft',
      keyEpoch: 0,
      payslips: [],
      sealed: { iv: '00', tag: '00', body: '00' }
    };
    const file = async (r: RunToFile) => {
      await keptNow.run(signRunFiling(CO, r, ADA.signingSecret as Hex));
    };
    await file(run);
    expect((await enter('ada', [byAda(runEntry(CO, run, 1))])).status).toBe(201);
    const later = { ...run, status: 'proposed' } as RunToFile;
    await file(later);
    expect((await enter('ada', [byAda(runEntry(CO, later, 2))])).status).toBe(201);
    /* The seat files the run's first bytes again, and enters them as the newest version. */
    await file(run);
    /* RED WHEN: a run's newest version may be entered as an older version's bytes - a stale version made to look anchored. */
    expect((await enter('ada', [byAda(runEntry(CO, run, 3))])).body).toMatchObject({ refused: 'rolled-back' });
    expect((await entriesHeld(CO)).filter((e) => e.id === run.id).map((e) => e.version)).toEqual([1, 2]);
  });

  it('takes an entry another seat signed from any member, judged by its own signature; refuses one no seat signed, and one whose signature does not cover it; judges no role', async () => {
    /* RED WHEN: an entry is judged by who hands it in, not by who signed it - a device keeping another seat's entry could never file it again. */
    const adas = byAda(await aRecordFiledBy(ADA, 'emp_manifest4'));
    expect((await enter('bo', [adas])).status).toBe(201);
    expect((await entriesHeld(CO)).map(entryIdOf)).toContain(entryIdOf(adas));
    /* RED WHEN: an entry signed by a key no seat holds is entered, whoever hands it in. */
    expect(
      (await enter('bo', [signManifestEntry(CO, person('emp_manifest3', 1), STRANGER.secret)])).body
    ).toMatchObject({ refused: 'no-entry' });
    const bent = { ...byAda(person('emp_manifest3', 1)), version: 2 };
    expect((await enter('ada', [bent])).body).toMatchObject({ refused: 'not-an-entry' });
    /*
     * Bo is an approver, and a roster is not his to file: RED WHEN the service refuses his entry for his role rather than
     * for what it can check - here, that no roster of that digest is kept. Only a member's device judges his role.
     */
    const roster = signManifestEntry(
      CO,
      { store: 'company', kind: 'roster', id: 'roster', version: 1, digest: 'c3'.repeat(32) },
      BO.signingSecret as Hex
    );
    expect((await enter('bo', [roster])).body).not.toMatchObject({ refused: 'role-may-not-file' });
    /* RED WHEN: somebody who is not a member of the company reaches its manifest at all. */
    expect((await sendAs('eve')(`/api/accounts/${CO}/manifest`, { method: 'GET' })).status).toBe(404);
    expect(
      (await enter('eve', [signManifestEntry(CO, person('emp_manifest3', 1), EVE.signingSecret as Hex)])).status
    ).toBe(404);
  });

  it("keeps a directory version's entry only when it is the digest of the directory filing kept at that version", async () => {
    const filings = await readCompany((reads) => reads.directoryFilingsOf());
    const wrong = byAda({ ...directoryEntry(filings[0]!), digest: 'd4'.repeat(32) });
    /* RED WHEN: a seat may witness a directory version with bytes the directory never held. */
    expect((await enter('ada', [wrong])).body).toMatchObject({ refused: 'not-the-directory' });
    expect(
      (await enter('bo', [signManifestEntry(CO, directoryEntry(filings[0]!), BO.signingSecret as Hex)])).status
    ).toBe(201);
  });
});

describe('THE NEWEST VERSION ENTERED, AND THE ENTRIES NOT YET ANCHORED', () => {
  const newest = (records: unknown) =>
    sendAs('ada')(`/api/accounts/${CO}/manifest/newest`, { method: 'POST', body: JSON.stringify({ records }) });
  it('answers the newest version entered of each record asked, 0 for one never entered, and refuses a list that names no record', async () => {
    await aRecordFiledBy(ADA, 'emp_newest1');
    const two = byAda(await aRecordFiledBy(ADA, 'emp_newest1'));
    expect((await enter('ada', [two])).status).toBe(201);
    /* RED WHEN: the version a filer numbers its next entry from is not the newest entered, or a record never entered is given one. */
    expect(
      (
        await newest([
          { store: 'run', kind: 'run', id: 'run_never' },
          { store: 'company', kind: two.kind, id: 'emp_newest1' },
          { store: 'run', kind: 'run', id: 'run_never' },
          { store: 'company', kind: two.kind, id: 'emp_newest1' }
        ])
      ).body
    ).toEqual({ versions: [0, 2, 0, 2] });
    expect((await newest([{ store: 'nowhere', kind: 'x', id: 'y' }])).status).toBe(400);
  });
  it("serves every entry newer than its record's leaf at a root it keeps, refuses a root it keeps none for, and keeps no whole-manifest or batch route", async () => {
    const e = byAda(await aRecordFiledBy(ADA, 'emp_pending1'));
    expect((await enter('ada', [e])).status).toBe(201);
    const founding = (await headersHeld(CO))[0]!;
    /* RED WHEN: an entry not yet anchored at the root asked is left out, or one its leaf there already holds is served as waiting. */
    const waiting = entriesServed((await pendingAt(founding.root)).body).map(entryIdOf);
    expect(waiting).toContain(entryIdOf(e));
    expect(waiting).not.toContain(founding.changes[0]!.leaf.entryId);
    /* At the empty tree every entry is waiting. */
    expect(entriesServed((await pendingAt(GENESIS.root)).body).map(entryIdOf)).toContain(
      founding.changes[0]!.leaf.entryId
    );
    /* RED WHEN: a root no header kept makes is read against anyway. */
    expect((await pendingAt('ee'.repeat(32))).body).toMatchObject({ refused: 'root-not-kept' });
    /* RED WHEN: the old whole manifest or the old batch header is still served or kept beside the tree. */
    expect((await sendAs('ada')(`/api/accounts/${CO}/manifest`, { method: 'GET' })).status).toBe(404);
    expect((await sendAs('ada')(`/api/accounts/${CO}/manifest/batches`, { method: 'POST', body: '{}' })).status).toBe(
      404
    );
  });
});

describe('THE STORE ITSELF, GIVEN ONE REQUEST THAT ROLLS A RECORD BACK', () => {
  it('REFUSES A REQUEST WHOSE LATER ENTRY NAMES BYTES AN EARLIER ENTRY OF THE SAME REQUEST NAMED, AND KEEPS NOTHING OF IT', async () => {
    const kept = await aCompanyKept('acc_rolled');
    const at = (version: number, digest: string): ManifestEntry => ({
      store: 'company',
      kind: 'policy',
      id: 'pol_rolled',
      version,
      digest,
      filedBy: { publicKey: '0a'.repeat(32), signature: '' }
    });
    /* RED WHEN: a rollback inside one request is kept - a third version naming the first's bytes, entered beside them. */
    expect(
      await kept.write((ops) =>
        ops.enterInManifest([at(1, 'd1'.repeat(32)), at(2, 'd2'.repeat(32)), at(3, 'd1'.repeat(32))])
      )
    ).toMatchObject({ why: 'rolled-back' });
    expect(await kept.read((reads) => reads.entriesPendingAt(EMPTY_ROOT))).toEqual([]);
  });
});

describe("THE COMPANY'S RECORD TREE ON THE SERVICE", () => {
  const page = async (after: number, limit = 64) =>
    sendAs('ada')(`/api/accounts/${CO}/manifest/tree/headers?after=${after}&limit=${limit}`, { method: 'GET' });
  const keepHeader = (as: string, header: unknown) =>
    sendAs(as)(`/api/accounts/${CO}/manifest/tree/headers`, { method: 'POST', body: JSON.stringify({ header }) });
  const prove = (body: unknown) =>
    sendAs('ada')(`/api/accounts/${CO}/manifest/tree/proofs`, { method: 'POST', body: JSON.stringify(body) });
  /* The header Acme was founded with is kept already, Ada's first anchor: the one a test's next header follows. */
  const founding = async () => (await headersHeld(CO))[0]!;
  const nextHeader = async () => {
    const e = byAda(await aRecordFiledBy(ADA, 'emp_tree1'));
    expect((await enter('ada', [e])).status).toBe(201);
    const f = await founding();
    const before = { seq: f.seq, head: acmeChain.landed[0]!.head as Hex, root: f.root, dirVersion: f.dirVersion };
    const made = (await treeHeaderHere(
      {
        accountId: CO,
        tree: treeServiceOf(serviceSource(apiAs('ada'), CO)),
        signingSecret: ADA.signingSecret as Hex,
        tag: tagInATest(ADA.signingSecret as Hex),
        held: HELD,
        at: new Date()
      },
      before,
      [e]
    ))!;
    return { e, made };
  };

  it('keeps the next header signed by a seat that may anchor, serves it a page at a time with its entries, and proves its leaf', async () => {
    const { e, made } = await nextHeader();
    const kept = (await headersHeld(CO)).length;
    /* RED WHEN: a header that a seat signed and whose changes make its roots is not kept - no device could ever check it. */
    expect((await keepHeader('ada', made.header)).status).toBe(201);
    expect(await headersHeld(CO)).toContainEqual(made.header);
    /* RED WHEN: a header filed again is kept twice. */
    expect((await keepHeader('ada', made.header)).status).toBe(201);
    expect(await headersHeld(CO)).toHaveLength(kept + 1);
    const p = (await page(made.header.seq - 1)).body;
    /* RED WHEN: the page leaves out the header, or the entry its change names. */
    expect(bodyList(p, 'headers')).toHaveLength(1);
    expect(entriesServed(p).map(entryIdOf)).toEqual([entryIdOf(e)]);
    expect(bodyList((await page(made.header.seq)).body, 'headers')).toHaveLength(0);
    const asked: ProofsAsk = {
      root: made.header.root,
      records: [{ store: 'company', kind: e.kind, id: e.id }],
      kinds: [{ store: 'run', kind: 'run' }]
    };
    const given = await serviceSource(apiAs('ada'), CO).proofs(asked);
    if (given === null) throw new Error('the service keeps no tree at the root its header names');
    /* RED WHEN: the proof served does not make the root the header names, for the leaf and the empty kind asked. */
    expect(
      provenRefusal(
        made.header.root,
        {
          records: [{ name: asked.records[0]!, leaf: given.records[0] ?? null }],
          kinds: [{ kind: asked.kinds[0]!, leaves: given.kinds[0] ?? [] }]
        },
        given.proof
      )
    ).toBeNull();
    /* RED WHEN: a root no header kept makes is proven against anyway. */
    expect((await prove({ ...asked, root: 'ee'.repeat(32) })).body).toMatchObject({ refused: 'root-not-kept' });
  });

  it('refuses a header that does not follow one kept, one not signed as it says, and one from a key no seat of the person holds', async () => {
    const kept = await founding();
    const held = (await headersHeld(CO)).length;
    const e = byAda(await aRecordFiledBy(ADA, 'emp_tree2'));
    expect((await enter('ada', [e])).status).toBe(201);
    const stray = signTreeHeader({ ...kept, seq: 5 }, ADA.signingSecret as Hex);
    /* RED WHEN: a header following no header kept is kept - a device could be served a tree that starts nowhere. */
    expect((await keepHeader('ada', stray)).body).toMatchObject({ refused: 'not-the-next-header' });
    /* RED WHEN: a header whose signature does not cover it is kept. */
    expect((await keepHeader('ada', { ...kept, at: '2026-10-11T00:00:00.000Z' })).body).toMatchObject({
      refused: 'not-a-header'
    });
    /* RED WHEN: a header signed by a key no seat that may anchor holds is kept, whoever hands it in. */
    expect((await keepHeader('bo', signTreeHeader(kept, STRANGER.secret))).status).toBe(403);
    expect(await headersHeld(CO)).toHaveLength(held);
    /*
     * RED WHEN: a header is judged by the directory now rather than as it stood at the version the header names - Bo's
     * seat may anchor now, but held no seat at the founding header's version, so he could not have anchored it.
     */
    expect(kept.dirVersion).toBe(1);
    expect((await keepHeader('ada', signTreeHeader(kept, BO.signingSecret as Hex))).status).toBe(403);
    expect(await headersHeld(CO)).toHaveLength(held);
    /* RED WHEN: a header is judged by who hands it in, not by who signed it - a device keeping another seat's header could never file it again. */
    expect((await keepHeader('bo', kept)).status).toBe(201);
    expect(await headersHeld(CO)).toHaveLength(held);
    /* RED WHEN: a page is read with no seq to read after. */
    expect((await sendAs('ada')(`/api/accounts/${CO}/manifest/tree/headers`, { method: 'GET' })).status).toBe(400);
  });

  it('READS A PAGE, THE ENTRIES WAITING AND THE PROOFS AT A ROOT FROM WHAT THEY NAME: WITH EVERY OLDER HEADER GONE, EACH IS ANSWERED THE SAME', async () => {
    const { e, made } = await nextHeader();
    expect((await keepHeader('ada', made.header)).status).toBe(201);
    const asked = {
      root: made.header.root,
      records: [{ store: 'company', kind: e.kind, id: e.id }],
      kinds: [{ store: 'run', kind: 'run' }]
    };
    const reads = async () => [
      (await page(made.header.seq - 1)).body,
      (await pendingAt(made.header.root)).body,
      (await prove(asked)).body
    ];
    const before = await reads();
    expect(before[2]).not.toMatchObject({ refused: 'root-not-kept' });
    const sql = fileDatabaseOwner();
    const older = await sql`DELETE FROM tree_headers WHERE company = ${CO} AND seq < ${made.header.seq} RETURNING *`;
    try {
      /* RED WHEN: a read of the tree builds it again from every header the company kept, rather than reading the rows it answers from. */
      expect(older.length).toBeGreaterThan(0);
      expect(await reads()).toEqual(before);
    } finally {
      await sql`INSERT INTO tree_headers OVERRIDING SYSTEM VALUE SELECT * FROM jsonb_populate_recordset(NULL::tree_headers, ${sql.json(older.map((r) => ({ ...r })))})`;
    }
  });
  it('builds the kept tree and the entries again when the data they were built from is replaced, as a reset or a failed write does', async () => {
    const { e } = await nextHeader();
    expect(await entriesHeld(CO)).toContainEqual(e);
    /* The company's tree and manifest rows taken out, as a reset or a failed write leaves them, and put back after. */
    const sql = fileDatabaseOwner();
    const tables = ['tree_headers', 'tree_changes', 'tree_leaves', 'tree_nodes', 'manifest_entries'] as const;
    const gone = await Promise.all(tables.map((t) => sql`DELETE FROM ${sql(t)} WHERE company = ${CO} RETURNING *`));
    try {
      /* RED WHEN: the store answers from a tree or an entry kept for data that is gone. */
      expect((await readCompany((reads) => reads.headersPage(-1, HEADERS_AT_ONCE))).headers).toEqual([]);
      expect(await entriesHeld(CO)).toEqual([]);
    } finally {
      for (const [i, t] of tables.entries()) {
        await sql`INSERT INTO ${sql(t)} OVERRIDING SYSTEM VALUE SELECT * FROM jsonb_populate_recordset(NULL::${sql(t)}, ${sql.json(gone[i]!.map((r) => ({ ...r })))})`;
      }
    }
  });
  it("reads the tree through the page's own client: a page, the proofs, the entries not yet anchored, and a root not kept answered as none", async () => {
    const client = treeServiceOf(serviceSource(apiAs('ada'), CO));
    const kept = await founding();
    /* RED WHEN: the client drops the entries or the older leaves a page carries, or reads a page that is not one. */
    const p = await client.headersAfter(CO, -1, 1);
    expect(p.headers).toEqual([kept]);
    expect(p.entries.map((x) => entryIdOf(entryOf(x))).sort()).toEqual(kept.changes.map((c) => c.leaf.entryId).sort());
    const asked = {
      root: kept.root,
      records: [{ store: kept.changes[0]!.leaf.store, kind: kept.changes[0]!.leaf.kind, id: kept.changes[0]!.leaf.id }],
      kinds: []
    };
    const given = (await client.proofs(CO, asked))!;
    expect(
      provenRefusal(kept.root, { records: [{ name: asked.records[0]!, leaf: given.records[0]! }] }, given.proof)
    ).toBeNull();
    /* RED WHEN: the entries not yet anchored are not read, or a root not kept is read as an empty tree. */
    expect(Array.isArray(await client.pending(CO, kept.root))).toBe(true);
    expect(await client.pending(CO, 'ee'.repeat(32))).toBeNull();
    /* RED WHEN: a root the service keeps no header for is read as an empty tree rather than as none. */
    expect(await client.proofs(CO, { ...asked, root: 'ee'.repeat(32) })).toBeNull();
  });
});

describe('THE ENTRIES WAITING AT A ROOT ARE THOSE READING EVERY ENTRY FILED WOULD FIND WAITING THERE', () => {
  const COMPANY = 'acct_open_at';
  const KEY = newSigningKeypair();
  const p = (id: string, version: number) =>
    signManifestEntry(
      COMPANY,
      {
        store: 'company',
        kind: 'person',
        id,
        version,
        digest: `${id}v${version}`.padEnd(64, '0').replace(/[^0-9a-f]/gu, 'a') as Hex
      },
      KEY.secret
    );
  it('serves at every root what reading every entry would, a raced anchor included', async () => {
    const kept = await aCompanyKept(COMPANY);
    let head: CheckedHead = GENESIS;
    /** Anchors `es` from the head kept last - or, with `from`, from that head: an anchor that races the one kept. */
    const anchor = async (es: readonly ManifestEntry[], from: CheckedHead = head): Promise<TreeHeader> => {
      const made = (await nextHeaderOver((ask) => kept.read((reads) => reads.treeForProofs(ask)), {
        company: COMPANY,
        before: from,
        entries: es,
        secret: KEY.secret,
        at: '2026-10-11T00:00:00.000Z'
      }))!;
      expect(await kept.write((ops) => ops.fileTreeHeader(made.header))).toBeNull();
      const [next] = await headsByTheAccount([headStepOf(made.header)]);
      if (from === head) head = checkedAfter(made.header, next!);
      return made.header;
    };
    const ones = Array.from({ length: 40 }, (_, i) => p(`p${i}`, 1));
    expect(await kept.write((ops) => ops.enterInManifest(ones))).toBeNull();
    const first = await anchor(ones);
    const atFirst = head;
    const [p7, p8, p9] = [p('p7', 2), p('p8', 2), p('p9', 2)];
    expect(await kept.write((ops) => ops.enterInManifest([p7, p8, p9]))).toBeNull();
    const second = await anchor([p7]);
    /* An anchor that raced the second, from the first's head, anchoring Bo's p8 at version 2: kept, never the chain's. */
    const raced = await anchor([p8], atFirst);
    const all = [...ones, p7, p8, p9];
    const everyRecord = all.map((e) => ({ store: e.store, kind: e.kind, id: e.id }));
    for (const root of [EMPTY_ROOT, first.root, second.root, raced.root]) {
      /* RED WHEN: the records open at a root leave out one whose entry waits there - the device would hold a filing as never entered. */
      expect(await kept.read((reads) => reads.entriesPendingAt(root))).toEqual(
        pendingIn(await kept.read((reads) => reads.treeForProofs({ root, records: everyRecord, kinds: [] })), all, root)
      );
    }
    /* RED WHEN: an entry anchored at the newest root is still served as waiting there, or one waiting is left out. */
    expect(
      (await kept.read((reads) => reads.entriesPendingAt(second.root)))!.map((e) => `${e.id}@${e.version}`)
    ).toEqual(['p8@2', 'p9@2']);
    expect(await kept.read((reads) => reads.entriesPendingAt('ee'.repeat(32) as Hex))).toBeNull();
  });
});

describe('A HEADER FILED AGAIN WITH ITS ENTRIES, WHERE THE SERVICE NO LONGER HOLDS THEM', () => {
  const COMPANY = 'acct_header_entries';
  const KEY = newSigningKeypair();
  const p = (id: string, version: number) =>
    signManifestEntry(
      COMPANY,
      {
        store: 'company',
        kind: 'person',
        id,
        version,
        digest: `${id}v${version}`.padEnd(64, '0').replace(/[^0-9a-f]/gu, 'a') as Hex
      },
      KEY.secret
    );
  const headerOver = async (
    kept: Pick<CompanyReadsAt, 'read'>,
    from: CheckedHead,
    es: readonly ManifestEntry[]
  ): Promise<TreeHeader> =>
    (await nextHeaderOver((ask) => kept.read((reads) => reads.treeForProofs(ask)), {
      company: COMPANY,
      before: from,
      entries: es,
      secret: KEY.secret,
      at: '2026-10-11T00:00:00.000Z'
    }))!.header;

  it('refuses by name a header handing in a version the records already hold under another signer', async () => {
    const kept = await aCompanyKept(COMPANY);
    const a = p('qa', 1);
    expect(await kept.write((ops) => ops.enterInManifest([a]))).toBeNull();
    const first = await headerOver(kept, GENESIS, [a]);
    expect(await kept.write((ops) => ops.fileTreeHeader(first))).toBeNull();
    const [next] = await headsByTheAccount([headStepOf(first)]);
    const held = p('qb', 1);
    expect(await kept.write((ops) => ops.enterInManifest([held]))).toBeNull();
    const again = signManifestEntry(COMPANY, held, newSigningKeypair().secret);
    const second = await headerOver(kept, checkedAfter(first, next!), [again]);
    /* RED WHEN: the same version signed by another signer is entered again, thrown by the database or kept unnamed. */
    expect(await kept.write((ops) => ops.fileTreeHeader(second, [again]))).toMatchObject({
      why: 'not-newer',
      entry: again
    });
    expect(await kept.read((reads) => reads.entriesPendingAt(first.root))).toEqual([held]);
    expect(await kept.write((ops) => ops.enterInManifest([p('qc', 2)]))).toBeNull();
    const older = p('qc', 1);
    /* RED WHEN: an entry handed in with a header is entered outside the manifest's rule, below a newer version. */
    const refiled = await headerOver(kept, checkedAfter(first, next!), [older]);
    expect(await kept.write((ops) => ops.fileTreeHeader(refiled, [older]))).toMatchObject({
      why: 'superseded',
      entry: older
    });
  });

  it('keeps the entries its changes name with it, needing no record bytes, and never one it does not name', async () => {
    const kept = await aCompanyKept(COMPANY);
    const a = p('pa', 1);
    expect(await kept.write((ops) => ops.enterInManifest([a]))).toBeNull();
    const first = await headerOver(kept, GENESIS, [a]);
    expect(await kept.write((ops) => ops.fileTreeHeader(first))).toBeNull();
    const [next] = await headsByTheAccount([headStepOf(first)]);
    /* The entry the second header names is one this store no longer holds: never entered here, as after a lost write. */
    const lost = p('pb', 1);
    const second = await headerOver(kept, checkedAfter(first, next!), [lost]);
    /* RED WHEN: a header is kept naming an entry nobody handed in. */
    expect(await kept.write((ops) => ops.fileTreeHeader(second))).toMatch(/does not hold/u);
    /* RED WHEN: an entry its changes do not name is kept with it - any member could put entries in the company's records. */
    const other = p('pc', 1);
    expect(await kept.write((ops) => ops.fileTreeHeader(second, [other]))).toMatch(/does not hold/u);
    expect(await kept.read((reads) => reads.newestEnteredOf(['company:person:pc']))).toEqual([0]);
    /* RED WHEN: the entry handed in with the header is not kept with it - the header would stay one every device stops at. */
    expect(await kept.write((ops) => ops.fileTreeHeader(second, [lost, other]))).toBeNull();
    expect(await kept.read((reads) => reads.entriesPendingAt(first.root))).toEqual([lost]);
    expect(await kept.read((reads) => reads.newestEnteredOf(['company:person:pb']))).toEqual([1]);
    expect(await kept.read((reads) => reads.newestEnteredOf(['company:person:pc']))).toEqual([0]);
  });

  it('the route refuses what is handed in with a header that is not a signed entry of this company, or that its changes do not name', async () => {
    const keepWith = (header: unknown, entries: unknown[]) =>
      sendAs('ada')(`/api/accounts/${CO}/manifest/tree/headers`, {
        method: 'POST',
        body: JSON.stringify({ header, entries })
      });
    const founding = (await headersHeld(CO))[0]!;
    const named = (await entriesHeld(CO)).find((x) => entryIdOf(x) === founding.changes[0]!.leaf.entryId)!;
    /* RED WHEN: an entry no change of the header names is taken with it. */
    expect((await keepWith(founding, [byAda(person('emp_not_named', 1))])).body).toMatchObject({
      refused: 'not-the-headers-entry'
    });
    /* RED WHEN: what is handed in with a header is not checked to be a signed entry of this company before anything else is read of it. */
    expect((await keepWith(founding, [{ ...named, filedBy: undefined }])).body).toMatchObject({
      refused: 'not-the-headers-entry'
    });
    /* A header's own entry handed in with it is answered as the header is: kept once. */
    expect((await keepWith(founding, [named])).status).toBe(201);
  });

  it("THE ROUTE KEEPS AN ENTRY HANDED IN WITH A HEADER ONLY FOR A SEAT THAT COULD FILE ITS RECORD AS THE DIRECTORY STOOD AT THE HEADER, SO NO ANCHORING SEAT CAN PUT A VERSION OF ANOTHER SEAT'S RECORD IN THE COMPANY'S RECORDS", async () => {
    const keepWith = (header: unknown, entries: unknown[]) =>
      sendAs('ada')(`/api/accounts/${CO}/manifest/tree/headers`, {
        method: 'POST',
        body: JSON.stringify({ header, entries })
      });
    const f = (await headersHeld(CO))[0]!;
    const before = { seq: f.seq, head: acmeChain.landed[0]!.head as Hex, root: f.root, dirVersion: f.dirVersion };
    /* A header racing the one the chain holds, signed by Ada's seat, which may anchor, naming a high version of a person record. */
    const headerNaming = async (e: ManifestEntry) =>
      (await treeHeaderHere(
        {
          accountId: CO,
          tree: treeServiceOf(serviceSource(apiAs('ada'), CO)),
          signingSecret: ADA.signingSecret as Hex,
          tag: tagInATest(ADA.signingSecret as Hex),
          held: HELD,
          at: new Date()
        },
        before,
        [e]
      ))!.header;
    /* Bo held no seat at the version that header names, and a stranger's key holds none at all. */
    for (const by of [BO.signingSecret as Hex, STRANGER.secret]) {
      const forged = signManifestEntry(CO, person('emp_forged', 50), by);
      const res = await keepWith(await headerNaming(forged), [forged]);
      /*
       * RED WHEN: an entry handed in with a header is kept without its filer judged - one seat that may anchor could raise
       * another record's newest version to any number, and every honest later version of it is refused as superseded.
       */
      expect(res.status).toBe(403);
      expect(await readCompany((reads) => reads.newestEnteredOf(['company:person:emp_forged']))).toEqual([0]);
      expect((await entriesHeld(CO)).map(entryIdOf)).not.toContain(entryIdOf(forged));
    }
  });

  it('the route answers by name, with nothing kept, a header handing in a version older than one the records hold', async () => {
    const one = byAda(await aRecordFiledBy(ADA, 'emp_superseded_by_header'));
    const two = byAda(await aRecordFiledBy(ADA, 'emp_superseded_by_header'));
    expect((await enter('ada', [two])).status).toBe(201);
    const f = (await headersHeld(CO))[0]!;
    const before = { seq: f.seq, head: acmeChain.landed[0]!.head as Hex, root: f.root, dirVersion: f.dirVersion };
    const header = (await treeHeaderHere(
      {
        accountId: CO,
        tree: treeServiceOf(serviceSource(apiAs('ada'), CO)),
        signingSecret: ADA.signingSecret as Hex,
        tag: tagInATest(ADA.signingSecret as Hex),
        held: HELD,
        at: new Date()
      },
      before,
      [one]
    ))!.header;
    const headersBefore = (await headersHeld(CO)).length;
    const res = await sendAs('ada')(`/api/accounts/${CO}/manifest/tree/headers`, {
      method: 'POST',
      body: JSON.stringify({ header, entries: [one] })
    });
    /* RED WHEN: the store's refusal of a header's entry is not answered by name, so the device cannot tell why. */
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ refused: 'superseded' });
    expect((await headersHeld(CO)).length).toBe(headersBefore);
    expect((await entriesHeld(CO)).map(entryIdOf)).not.toContain(entryIdOf(one));
  });
});

describe("A COMPANY'S FOUNDING RECORDS ENTERED AFTER LATER VERSIONS OF THEM, BEFORE ITS FIRST HEADER", () => {
  const KEY = newSigningKeypair();
  const digestOf = (n: number) => n.toString(16).padStart(2, '0').repeat(32) as Hex;
  const at = (company: string, kind: string, id: string, version: number, n: number) =>
    signManifestEntry(company, { store: 'company', kind, id, version, digest: digestOf(n) }, KEY.secret);
  const headerOver = async (
    kept: Pick<CompanyReadsAt, 'read'>,
    company: string,
    es: readonly ManifestEntry[]
  ): Promise<TreeHeader> =>
    (await nextHeaderOver((ask) => kept.read((reads) => reads.treeForProofs(ask)), {
      company,
      before: GENESIS,
      entries: es,
      secret: KEY.secret,
      at: '2026-10-21T00:00:00.000Z'
    }))!.header;

  it('enters the first roster and the first state below their later versions while no header is kept, and the later version stays the newest', async () => {
    const company = 'acct_founding_late';
    const kept = await aCompanyKept(company);
    expect(
      await kept.write((ops) =>
        ops.enterInManifest([at(company, 'roster', 'signers', 2, 0x12), at(company, 'roster', 'signers', 3, 0x13)])
      )
    ).toBeNull();
    expect(await kept.write((ops) => ops.enterInManifest([at(company, 'state', '0', 2, 0x22)]))).toBeNull();
    /* RED WHEN: a company whose roster was filed again before its first anchor can never enter the roster it was founded with. */
    expect(
      await kept.write((ops) =>
        ops.enterInManifest([at(company, 'roster', 'signers', 1, 0x11), at(company, 'state', '0', 1, 0x21)])
      )
    ).toBeNull();
    /* RED WHEN: entering the first roster late makes the service answer it as the newest - a device would be served version 1. */
    expect(await kept.read((reads) => reads.newestEnteredOf(['company:roster:signers']))).toEqual([3]);
    expect(await kept.read((reads) => reads.newestEnteredOf(['company:state:0']))).toEqual([2]);
    /* RED WHEN: a first roster entered late is entered twice when its device offers it again. */
    expect(await kept.write((ops) => ops.enterInManifest([at(company, 'roster', 'signers', 1, 0x11)]))).toBeNull();
    /* RED WHEN: a second first roster with other bytes is entered late - two founding rosters for one anchor to choose from. */
    expect(await kept.write((ops) => ops.enterInManifest([at(company, 'roster', 'signers', 1, 0x19)]))).toMatchObject({
      why: 'superseded',
      newest: 3
    });
    expect(
      (await kept.read((reads) => reads.entriesPendingAt(EMPTY_ROOT)))
        ?.filter((e) => e.kind === 'roster')
        .map((e) => e.version)
    ).toEqual([2, 3, 1]);
  });

  it('refuses below a later version every record but a first roster or first state, and those too once a header is kept', async () => {
    const company = 'acct_founding_closed';
    const kept = await aCompanyKept(company);
    expect(
      await kept.write((ops) =>
        ops.enterInManifest([at(company, 'person', 'emp_late', 3, 0x33), at(company, 'roster', 'signers', 3, 0x13)])
      )
    ).toBeNull();
    /* RED WHEN: any record's first version is entered below a later one - a service could put a stale version in the next batch. */
    expect(await kept.write((ops) => ops.enterInManifest([at(company, 'person', 'emp_late', 1, 0x31)]))).toMatchObject({
      why: 'superseded',
      newest: 3
    });
    /* RED WHEN: a roster version other than the first is entered below a later one. */
    expect(await kept.write((ops) => ops.enterInManifest([at(company, 'roster', 'signers', 2, 0x12)]))).toMatchObject({
      why: 'superseded',
      newest: 3
    });
    /* RED WHEN: a state of another key epoch counts as the company's first state. */
    expect(await kept.write((ops) => ops.enterInManifest([at(company, 'state', '1', 2, 0x42)]))).toBeNull();
    expect(await kept.write((ops) => ops.enterInManifest([at(company, 'state', '1', 1, 0x41)]))).toMatchObject({
      why: 'superseded',
      newest: 2
    });
    /* RED WHEN: a first roster naming the bytes of a later version is entered - a record rolled back. */
    expect(await kept.write((ops) => ops.enterInManifest([at(company, 'roster', 'signers', 1, 0x13)]))).toMatchObject({
      why: 'rolled-back'
    });
    const first = await headerOver(kept, company, [at(company, 'roster', 'signers', 3, 0x13)]);
    expect(await kept.write((ops) => ops.fileTreeHeader(first))).toBeNull();
    /* RED WHEN: the first roster is entered below a later version after a header is kept - the anchor already stands without it. */
    expect(await kept.write((ops) => ops.enterInManifest([at(company, 'roster', 'signers', 1, 0x11)]))).toMatchObject({
      why: 'superseded',
      newest: 3
    });
    expect(
      (await kept.read((reads) => reads.entriesPendingAt(EMPTY_ROOT)))
        ?.filter((e) => e.kind === 'roster')
        .map((e) => e.version)
    ).toEqual([3]);
  });
});
