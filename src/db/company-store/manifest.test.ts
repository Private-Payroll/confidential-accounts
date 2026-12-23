import { type Hex, newSigningKeypair } from 'vaults-core/core/crypto.js';
import { type ManifestEntry, signManifestEntry } from 'vaults-core/midnight/record-manifest.js';
import {
  checkedAfter,
  type CheckedHead,
  EMPTY_ROOT,
  GENESIS,
  headStepOf,
  type TreeHeader
} from 'vaults-core/midnight/record-tree.js';
import { FOUNDING_RECORDS } from 'vaults-core/midnight/records-held.js';
import { aSealedAccount } from 'vaults-core/testing/a-sealed-account-of-members.js';
import { headsByTheAccount, nextHeaderOver } from 'vaults-web-shared/testing/record-tree-double.js';
import { describe, expect, it } from 'vitest';

import { freshDatabase } from '../../testing/fresh-store.js';
import { aCompanyMade } from '../../testing/scopes-through-their-checks.js';
import { CompanyStore } from '../company-store.js';
import { PostgresStore } from '../postgres-store.js';
import { makeCompany } from '../scopes.js';
import { admitted, enterInManifest, manifestReadsAbout } from './manifest.js';
import { entriesOpenAt, entriesPendingAt } from './records-log.js';

const [STATE, ROSTER] = FOUNDING_RECORDS;
const d = (c: string): string => c.repeat(64);
const entry = (kind: string, id: string, version: number, digest: string): ManifestEntry => ({
  store: 'company',
  kind,
  id,
  version,
  digest,
  filedBy: { publicKey: d('f'), signature: d('e').repeat(2) }
});

/** Each filing in order; ANSWERED says how the rule answers each. */
const FILINGS: readonly (readonly ManifestEntry[])[] = [
  [entry('policy', 'p', 1, d('1'))],
  [entry('policy', 'p', 1, d('1'))],
  [entry('policy', 'p', 1, d('2'))],
  [entry('policy', 'p', 2, d('1'))],
  [entry('policy', 'p', 3, d('3'))],
  [entry('policy', 'p', 2, d('4'))],
  [entry(STATE!.kind, STATE!.id, 2, d('a'))],
  [entry(STATE!.kind, STATE!.id, 1, d('b'))],
  [entry(STATE!.kind, STATE!.id, 1, d('c'))],
  [entry(ROSTER!.kind, ROSTER!.id, 1, d('5')), entry(ROSTER!.kind, ROSTER!.id, 1, d('6'))],
  [entry('policy', 'q', 1, d('7')), entry('policy', 'q', 2, d('8')), entry('policy', 'q', 2, d('8'))],
  [entry('policy', 'r', 1, d('9')), entry('policy', 'r', 2, d('9'))]
];

/** How each filing of FILINGS is answered: entered (null), or its entry at `at` refused and why. */
const ANSWERED: readonly ({ readonly at: number; readonly why: string; readonly newest: number } | null)[] = [
  null,
  null,
  { at: 0, why: 'not-newer', newest: 1 },
  { at: 0, why: 'rolled-back', newest: 1 },
  null,
  { at: 0, why: 'superseded', newest: 3 },
  null,
  null,
  { at: 0, why: 'superseded', newest: 2 },
  { at: 1, why: 'not-newer', newest: 1 },
  { at: 2, why: 'not-newer', newest: 2 },
  { at: 1, why: 'rolled-back', newest: 1 }
];

describe("a company's manifest admits each entry by its rule, each question one indexed query", () => {
  it('answers every filing by the rule, and enters the entries it admits in the order filed', async () => {
    const { sql } = await freshDatabase();
    const store = await CompanyStore.open(sql);
    const { scope } = await makeCompany(store, 'c1', async () => undefined);
    for (const [i, filing] of FILINGS.entries()) {
      const now = await store.writeIn(scope, (s) => enterInManifest(s, filing));
      const answered = ANSWERED[i]!;
      expect(now).toEqual(
        answered === null ? null : { entry: filing[answered.at], why: answered.why, newest: answered.newest }
      );
    }
    const entered = [FILINGS[0]![0], FILINGS[4]![0], FILINGS[6]![0], FILINGS[7]![0]];
    expect(await store.readIn(scope, (s) => entriesPendingAt(s, EMPTY_ROOT))).toEqual(entered);
  });

  it("stops admitting a founding record's late first version once the company has filed a tree header", async () => {
    const { sql, owner } = await freshDatabase();
    const store = await CompanyStore.open(sql);
    const { scope } = await makeCompany(store, 'c1', async () => undefined);
    await store.writeIn(scope, (s) => enterInManifest(s, [entry(STATE!.kind, STATE!.id, 2, d('a'))]));
    await owner`INSERT INTO tree_headers (company, seq, root, raced, position, body) VALUES ('c1', 1, 'r', false, 9, '{}')`;
    const late = [entry(STATE!.kind, STATE!.id, 1, d('b'))];
    const ruled = await store.readIn(scope, async (s) => admitted(late, await manifestReadsAbout(s, late)));
    expect(ruled).toEqual({ refused: expect.objectContaining({ why: 'superseded', newest: 2 }) });
  });

  it('reads at a root only the entries of the records changed after its header, raced at or before it, or never anchored', async () => {
    const { sql } = await freshDatabase();
    const store = await PostgresStore.open(sql);
    const records = await CompanyStore.open(sql);
    const scope = await aCompanyMade(store, aSealedAccount('c1', []));
    const at = store.at(scope);
    const key = newSigningKeypair();
    const p = (id: string, version: number): ManifestEntry =>
      signManifestEntry(
        'c1',
        {
          store: 'company',
          kind: 'person',
          id,
          version,
          digest: (version * 100 + Number(id.slice(1))).toString(16).padStart(64, '0') as Hex
        },
        key.secret
      );
    let head: CheckedHead = GENESIS;
    const anchored = async (es: readonly ManifestEntry[], from: CheckedHead = head): Promise<TreeHeader> => {
      const { header } = (await nextHeaderOver((ask) => at.read((reads) => reads.treeForProofs(ask)), {
        company: 'c1',
        before: from,
        entries: es,
        secret: key.secret,
        at: '2026-10-11T00:00:00.000Z'
      }))!;
      expect(await at.write((ops) => ops.fileTreeHeader(header))).toBeNull();
      const [next] = await headsByTheAccount([headStepOf(header)]);
      if (from === head) head = checkedAfter(header, next!);
      return header;
    };
    const ones = Array.from({ length: 10 }, (_, i) => p(`p${i}`, 1));
    expect(await at.write((ops) => ops.enterInManifest(ones))).toBeNull();
    const first = await anchored(ones);
    const atFirst = head;
    expect(await at.write((ops) => ops.enterInManifest([p('p7', 2), p('p8', 2), p('p9', 2)]))).toBeNull();
    const second = await anchored([p('p7', 2)]);
    await anchored([p('p8', 2)], atFirst);
    const openAt = async (root: Hex): Promise<string[] | undefined> =>
      (await records.readIn(scope, (s) => entriesOpenAt(s, root)))?.map((e) => `${e.id}@${e.version}`);
    /* RED WHEN: a pending read takes every entry the company filed, so its cost grows with every filing. */
    expect(await openAt(first.root)).toEqual(['p7@1', 'p8@1', 'p9@1', 'p7@2', 'p8@2', 'p9@2']);
    expect(await openAt(second.root)).toEqual(['p7@1', 'p8@1', 'p9@1', 'p7@2', 'p8@2', 'p9@2']);
  });

  it("asks only its own company's manifest", async () => {
    const { sql } = await freshDatabase();
    const store = await CompanyStore.open(sql);
    const first = (await makeCompany(store, 'c1', async () => undefined)).scope;
    const second = (await makeCompany(store, 'c2', async () => undefined)).scope;
    await store.writeIn(first, (s) => enterInManifest(s, [entry('policy', 'p', 1, d('1'))]));
    await expect(
      store.writeIn(second, (s) => enterInManifest(s, [entry('policy', 'p', 1, d('2'))]))
    ).resolves.toBeNull();
  });
});
