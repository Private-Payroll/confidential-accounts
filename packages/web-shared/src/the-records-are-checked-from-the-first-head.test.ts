// The full check of a company's records from the first header, once per device, keeping only the heads, so a check
// cut short carries on from where it stopped.
import { OF_THE_PAGE } from 'midnight-identity/store';
import { type TestBrowser, testBrowser } from 'midnight-identity/store/browser-store.test-support';
import { type Hex, newSigningKeypair } from 'vaults-core/core/crypto.js';
import { entryIdOf, type ManifestEntryBody, signManifestEntry } from 'vaults-core/midnight/record-manifest.js';
import { GENESIS, signTreeHeader, type TreeHeader } from 'vaults-core/midnight/record-tree.js';
import { bodyField } from 'vaults-core/testing/answer-body.js';
import { describe, expect, it } from 'vitest';

import { PAYROLL_CACHES, PAYROLL_KINDS } from './kinds-in-the-wallets-store.js';
import type { TreeService } from './record-entered-here.js';
import { treeHeaderHere } from './records-anchored-here.js';
import { type FullCheckDoors, fullCheckHere } from './records-fully-checked-here.js';
import { aTreeCompany, headsByTheAccount, HELD_IN_A_TEST, tagInATest } from './testing/record-tree-double.js';
import { recordsHere } from './testing/records-here.js';
import { type CheckedHeads, checkedHeadsInMemory, type CheckedHeadsStore, type KeptHeader } from './tree-kept-here.js';
import { treeKeptHere } from './tree-kept-in-the-browser.js';

const COMPANY = 'acct_full_check';
const A = newSigningKeypair();
const seats = new Map<Hex, string>([[A.publicKey, 'seat-a']]);
const person = (id: string, version: number, digest: string): ManifestEntryBody => ({
  store: 'company',
  kind: 'person',
  id,
  version,
  digest: digest.repeat(32)
});

const aCompanyOf = async (n: number) => {
  const c = aTreeCompany(COMPANY);
  for (let i = 0; i < n; i += 1) {
    await c.anchor(
      [signManifestEntry(COMPANY, person(`p${i % 2}`, Math.floor(i / 2) + 1, (16 + i).toString(16)), A.secret)],
      A.secret
    );
  }
  return c;
};
const doorsOf = (
  c: Awaited<ReturnType<typeof aCompanyOf>>,
  checked: CheckedHeadsStore,
  tree: TreeService = c.service
): FullCheckDoors => ({
  accountId: COMPANY,
  tree,
  onChain: c.onChain,
  headsOf: headsByTheAccount,
  seatOf: (k: Hex) => seats.get(k) ?? null,
  checked,
  pageSize: 2
});

describe('THE FULL CHECK', () => {
  it('checks every header from the first to the head on chain, keeping each head and the last one checked from the first', async () => {
    const c = await aCompanyOf(5);
    const checked = checkedHeadsInMemory();
    const r = await fullCheckHere(doorsOf(c, checked));
    /* RED WHEN: the check stops short of the head the chain holds, or says it stopped. */
    expect(r.stop).toBeNull();
    expect(r.reached.head).toBe(c.head.head);
    const kept = (await checked.read(COMPANY))!;
    /* RED WHEN: a head checked is not kept, or the last one checked from the first is not the head reached. */
    expect(kept.heads).toEqual(c.landed.map((l) => l.head));
    expect(kept.fromZero).toEqual(c.head);
    expect(kept.latest).toEqual(c.head);
  });

  it('A CHECK CUT SHORT CARRIES ON FROM THE LAST HEAD IT CHECKED, asking the service for nothing before it', async () => {
    const c = await aCompanyOf(5);
    const checked = checkedHeadsInMemory();
    const asked: number[] = [];
    const withholding: TreeService = {
      ...c.service,
      headersAfter: async (company, seq, limit) => {
        asked.push(seq);
        const p = await c.service.headersAfter(company, seq, limit);
        return { ...p, headers: p.headers.filter((h) => bodyField(h, 'seq') !== 3) };
      }
    };
    const cut = await fullCheckHere(doorsOf(c, checked, withholding));
    /* RED WHEN: a header the service withholds is not stopped at as `not-given`. */
    expect(cut.stop).toMatchObject({ stop: 'not-given', seq: 3 });
    expect((await checked.read(COMPANY))!.fromZero!.seq).toBe(2);
    asked.length = 0;
    const counting: TreeService = {
      ...c.service,
      headersAfter: async (company, seq, limit) => {
        asked.push(seq);
        return c.service.headersAfter(company, seq, limit);
      }
    };
    const again = await fullCheckHere(doorsOf(c, checked, counting));
    expect(again.stop).toBeNull();
    /* RED WHEN: the check starts again from the first header instead of the last head it kept. */
    expect(asked[0]).toBe(2);
    expect((await checked.read(COMPANY))!.heads).toEqual(c.landed.map((l) => l.head));
  });

  it('a dishonest header the chain holds stops the check there, naming its key, and keeps every head before it', async () => {
    const c = await aCompanyOf(2);
    const bad = signTreeHeader(
      {
        ...structuredClone(c.headers[1]!),
        seq: 1,
        dirVersion: 4,
        changes: c.headers[1]!.changes.map((ch) => ({ ...ch, leaf: { ...ch.leaf, dirVersion: 4 } }))
      },
      A.secret
    );
    const d = aTreeCompany(COMPANY);
    await d.land(c.headers[0]!);
    await d.land(bad);
    for (const [id, e] of c.entries) d.entries.set(id, e);
    const checked = checkedHeadsInMemory();
    const r = await fullCheckHere(doorsOf(d, checked));
    expect(r.stop).toMatchObject({ stop: 'dishonest', seq: 1, anchoredBy: A.publicKey });
    expect((await checked.read(COMPANY))!.heads).toEqual([d.landed[0]!.head]);
  });

  it('ON A DEVICE THAT STARTED FROM A LATER HEAD, keeps what that start gave it, and the heads before it it found, while the check runs, and holds the check in its place only once it reaches the head on chain', async () => {
    const c = await aCompanyOf(5);
    const checked = checkedHeadsInMemory();
    const started: CheckedHeads = {
      latest: c.head,
      fromZero: null,
      heads: [c.landed[3]!.head, c.landed[4]!.head],
      base: 3,
      from: { by: 'vouched', seq: 3, head: c.landed[3]!.head, run: 'ee'.repeat(32), at: 1 },
      before: [{ from: 1, heads: [c.landed[1]!.head, c.landed[2]!.head], tied: { seq: 3, head: c.landed[3]!.head } }]
    };
    await checked.write(COMPANY, started);
    const withholding: TreeService = {
      ...c.service,
      headersAfter: async (company, seq, limit) => {
        const p = await c.service.headersAfter(company, seq, limit);
        return { ...p, headers: p.headers.filter((h) => bodyField(h, 'seq') !== 3) };
      }
    };
    const cut = await fullCheckHere(doorsOf(c, checked, withholding));
    expect(cut.stop).toMatchObject({ stop: 'not-given', seq: 3 });
    /* RED WHEN: a check cut short writes over what the device's start gave it - it would then hold heads from the first that stop short. */
    expect(await checked.read(COMPANY)).toEqual(started);
    const again = await fullCheckHere(doorsOf(c, checked));
    expect(again.stop).toBeNull();
    /* RED WHEN: a check that reached the head on chain from the first is not held in place of the start, or keeps the heads before a start it no longer has. */
    const fromTheFirst = {
      latest: c.head,
      fromZero: c.head,
      heads: c.landed.map((l) => l.head),
      recent: c.landed.map((_, i) => c.checkedAt(i))
    };
    expect(await checked.read(COMPANY)).toEqual(fromTheFirst);
    /* RED WHEN: a read that began from the start before the check from the first was held writes the start back over it. */
    await checked.write(COMPANY, started);
    expect(await checked.read(COMPANY)).toEqual(fromTheFirst);
  });

  it('nothing anchored yet is the empty head, checked at once', async () => {
    const c = await aCompanyOf(0);
    const r = await fullCheckHere(doorsOf(c, checkedHeadsInMemory()));
    expect(r).toEqual({ reached: GENESIS, stop: null });
  });
});

describe('WHAT A DEVICE KEEPS OF THE CHECK, IN ITS OWN DATABASE', () => {
  const head = (n: number) => n.toString(16).padStart(64, '0') as Hex;
  const heads = (n: number): CheckedHeads => ({
    latest: { ...GENESIS, seq: n - 1, head: head(n) },
    fromZero: { ...GENESIS, seq: n - 1, head: head(n) },
    heads: Array.from({ length: n }, (_, i) => head(i + 1))
  });
  const ME = { wrappingSecret: '4d'.repeat(32) as Hex };
  /** The tree as a fresh load of the page over the same browser keeps it. */
  const treeOn = (browser: TestBrowser) => treeKeptHere(recordsHere(browser), () => ME);
  it('keeps the heads per company, read back as written by a fresh read of the same database, and nothing for another company', async () => {
    const db = testBrowser();
    await treeOn(db).checked.write(COMPANY, heads(2));
    await treeOn(db).checked.write(COMPANY, heads(3));
    /* RED WHEN: what was kept is not read back from the device's database, on a fresh read. */
    expect(await treeOn(db).checked.read(COMPANY)).toEqual(heads(3));
    expect(await treeOn(db).checked.read('acct_other')).toBeNull();
  });
  it('keeps one row for each unnamed note, holding what it was last looked for in, overwritten by the next look', async () => {
    const db = testBrowser();
    await treeOn(db).unnamed.keep(COMPANY, ['v:n1', 'v:n2'], 'ada:1:1:0:1');
    /* RED WHEN: a note kept is not read back, or is read back for another note or another company. */
    expect(await treeOn(db).unnamed.lookedIn(COMPANY, ['v:n1', 'v:n2', 'v:n3'])).toEqual([
      'ada:1:1:0:1',
      'ada:1:1:0:1',
      null
    ]);
    await treeOn(db).unnamed.keep(COMPANY, ['v:n1'], 'ada:2:1:0:1');
    /* RED WHEN: a later look adds a row beside the first rather than overwriting it. */
    expect(await treeOn(db).unnamed.lookedIn(COMPANY, ['v:n1', 'v:n2'])).toEqual(['ada:2:1:0:1', 'ada:1:1:0:1']);
    expect(await treeOn(db).unnamed.lookedIn('acct_other', ['v:n1'])).toEqual([null]);
  });
  it('KEEPS THE HEADS IT CHECKED LAST WHOLE, FOR A RECOVERY RESUMING FROM ONE, AND DROPS ANY THAT ARE NOT HEADS CHECKED', async () => {
    const db = testBrowser();
    const two = heads(2);
    const recent = [two.fromZero!, { ...two.latest, seq: two.latest.seq + 1 }].map((h) => ({ ...h }));
    await treeOn(db).checked.write(COMPANY, { ...two, recent });
    /* RED WHEN: the heads checked last are not kept whole - a device that checked a batch a recovery gave up stops at it for good. */
    expect((await treeOn(db).checked.read(COMPANY))?.recent).toEqual(recent);
    // A kept head of a shape the type refuses, written as a browser's own store could hold it.
    const store = treeOn(db).checked;
    await Reflect.apply(store.write, store, [COMPANY, { ...two, recent: [{ seq: 'x' }] }]);
    /* RED WHEN: a kept head that is not one is believed, and a recovery followed from it. */
    expect((await treeOn(db).checked.read(COMPANY))?.recent).toBeUndefined();
    expect((await treeOn(db).checked.read(COMPANY))?.latest).toEqual(two.latest);
  });
  it('keeps where a device new to the company started, and the heads from it; a check from the first in their place writes every row again', async () => {
    const db = testBrowser();
    const started: CheckedHeads = {
      ...heads(1500),
      fromZero: null,
      base: 900,
      from: { by: 'vouched', seq: 900, head: head(901), run: 'ee'.repeat(32), at: 1_800_000_000_000 },
      before: [{ from: 10, heads: [head(7010), head(7011)], tied: { seq: 12, head: head(7012) } }]
    };
    await treeOn(db).checked.write(COMPANY, started);
    /* RED WHEN: where the device started, the seq its heads start from, or the heads before it it found, are not kept, or not read back. */
    expect(await treeOn(db).checked.read(COMPANY)).toEqual(started);
    /* RED WHEN: heads before the start kept otherwise than whole are believed: a run with a head that is not one, or tied before its own end. */
    for (const bad of [
      { from: 10, heads: ['zz'], tied: { seq: 12, head: head(7012) } },
      { from: 10, heads: [head(7010), head(7011)], tied: { seq: 10, head: head(7012) } }
    ]) {
      // Heads kept before of shapes the type refuses, written as a browser's own store could hold them.
      const store = treeOn(db).checked;
      await Reflect.apply(store.write, store, [COMPANY, { ...started, before: [bad] }]);
      const { before: _dropped, ...rest } = started;
      expect(await treeOn(db).checked.read(COMPANY)).toEqual(rest);
    }
    /* RED WHEN: a check from the first written in its place keeps the rows the started heads wrote - other heads under the same seqs. */
    await treeOn(db).checked.write(COMPANY, started);
    expect(await treeOn(db).checked.read(COMPANY)).toEqual(started);
    /* RED WHEN: a write that began before another on this device checked a newer head puts the older latest back. */
    const older = {
      ...started,
      latest: { ...started.latest, seq: started.latest.seq - 1, head: head(9999) },
      before: [{ from: 20, heads: [head(7020)], tied: { seq: 21, head: head(7021) } }]
    };
    await treeOn(db).checked.write(COMPANY, older);
    expect(await treeOn(db).checked.read(COMPANY)).toEqual({
      ...started,
      before: [...started.before!, ...older.before]
    });
    await treeOn(db).checked.write(COMPANY, started);
    const whole = { ...heads(1600), heads: Array.from({ length: 1600 }, (_, i) => head(i + 5000)) };
    await treeOn(db).checked.write(COMPANY, whole);
    expect(await treeOn(db).checked.read(COMPANY)).toEqual(whole);
    /* RED WHEN: a start is written back over a check from the first. */
    await treeOn(db).checked.write(COMPANY, started);
    expect(await treeOn(db).checked.read(COMPANY)).toEqual(whole);
  });
  it('keeps more heads than one row holds, a row at a time, and reads every one back in order', async () => {
    const db = testBrowser();
    await treeOn(db).checked.write(COMPANY, heads(1500));
    await treeOn(db).checked.write(COMPANY, heads(2100));
    /* RED WHEN: a head past the first row is lost, read out of order, or the rows written again drop one. */
    expect(await treeOn(db).checked.read(COMPANY)).toEqual(heads(2100));
  });
  it('A WRITE THAT FAILS THROWS AWAY NOTHING KEPT BEFORE IT, AND REFUSES NOTHING: THE CHECK CARRIES ON FROM WHAT WAS KEPT', async () => {
    const db = testBrowser();
    await treeOn(db).checked.write(COMPANY, heads(2));
    /* RED WHEN: a failed write throws, or leaves less than was kept before it, or keeps a count of heads it did not keep - the check would run from the first batch again. */
    const tree = treeOn(db);
    await tree.checked.read(COMPANY);
    db.fill('for-good');
    await expect(tree.checked.write(COMPANY, heads(5))).resolves.toBeUndefined();
    db.fill('freed');
    expect(await treeOn(db).checked.read(COMPANY)).toEqual(heads(2));
  });
  it('a browser with no database keeps nothing and refuses nothing: the check runs from the first again', async () => {
    const refused = (): never => {
      throw new Error('blocked');
    };
    const none = treeKeptHere(testBrowser().tab({ kinds: PAYROLL_KINDS, factory: refused }).of(OF_THE_PAGE), () => ME);
    await none.checked.write(COMPANY, heads(1));
    expect(await none.checked.read(COMPANY)).toBeNull();
    expect(await none.headers.at(COMPANY, 0)).toEqual([]);
  });
  it('keeps every header it signed and the last one it checked, with their entries and older leaves, read back by batch', async () => {
    const c = await aCompanyOf(3);
    const db = testBrowser();
    const keptOf = (h: TreeHeader): KeptHeader => ({
      header: h,
      entries: h.changes.map((ch) => c.entries.get(ch.leaf.entryId)!),
      leaves: []
    });
    await treeOn(db).headers.signed(COMPANY, keptOf(c.headers[1]!));
    /* A second header this device signed at the same batch - one that lost a race - is kept beside the first. */
    const loser = signTreeHeader({ ...c.headers[1]!, at: '2026-10-11T00:00:00.000Z' }, A.secret);
    await treeOn(db).headers.signed(COMPANY, keptOf(loser));
    await treeOn(db).headers.checked(COMPANY, keptOf(c.headers[2]!));
    await treeOn(db).headers.checked(COMPANY, keptOf(c.headers[1]!));
    /* RED WHEN: a header kept is not read back by its batch, or the last checked does not replace the one checked before it. */
    const read = (await treeOn(db).headers.at(COMPANY, 1)).map((k) => k.header);
    expect(read).toHaveLength(3);
    expect(read).toEqual(expect.arrayContaining([c.headers[1], loser]));
    expect(await treeOn(db).headers.at(COMPANY, 2)).toEqual([]);
    expect((await treeOn(db).headers.at(COMPANY, 1))[0]!.entries).toEqual(keptOf(c.headers[1]!).entries);
  });

  it('names no company and no header in the clear, and a header opens with the person’s own key alone', async () => {
    const c = await aCompanyOf(2);
    const browser = testBrowser();
    const kept: KeptHeader = { header: c.headers[1]!, entries: [], leaves: [] };
    await treeOn(browser).headers.signed(COMPANY, kept);
    await treeOn(browser).checked.write(COMPANY, heads(2));
    await treeOn(browser).unnamed.keep(COMPANY, ['a-note'], 'x');
    const stores = [
      ['midnight-wallet', 'records'],
      ...Object.values(PAYROLL_CACHES).map((name) => ['midnight-wallet-cache', name])
    ] as const;
    const all = await Promise.all(
      stores.flatMap(([db, name]): Promise<unknown>[] => [
        browser.raw(db!, name!, 'readonly', (st) => st.getAllKeys()),
        browser.raw(db!, name!, 'readonly', (st) => st.getAll())
      ])
    );
    const text = JSON.stringify(all, (_, x: unknown) =>
      ArrayBuffer.isView(x) ? Buffer.from(x.buffer, x.byteOffset, x.byteLength).toString('latin1') : x
    );
    /* RED WHEN: a row is named by the company's id, or a header is kept unsealed. */
    for (const secret of [COMPANY, 'a-note', c.headers[1]!.anchoredBy.publicKey]) expect(text).not.toContain(secret);
    const another = treeKeptHere(recordsHere(browser), () => ({ wrappingSecret: '5e'.repeat(32) as Hex }));
    expect(await another.headers.at(COMPANY, 1)).toEqual([]);
  });

  it('a header signed here that cannot be kept is refused before anything is sent; one only checked is not', async () => {
    const c = await aCompanyOf(2);
    const kept: KeptHeader = { header: c.headers[1]!, entries: [], leaves: [] };
    const browser = testBrowser();
    const tree = treeOn(browser);
    await tree.headers.at(COMPANY, 1);
    browser.fill('for-good');
    await expect(tree.headers.signed(COMPANY, kept)).rejects.toMatchObject({
      nothingWasSent: true,
      message: expect.stringMatching(/nothing was sent\. It is out of space/u)
    });
    /* RED WHEN: a company's records cannot be read on a full disk. */
    await expect(tree.headers.checked(COMPANY, kept)).resolves.toBeUndefined();
    /* RED WHEN: with no key released there is no word that the header was not kept, and the anchor goes on. */
    const noKey = treeKeptHere(recordsHere(), () => null);
    await expect(noKey.headers.signed(COMPANY, kept)).rejects.toHaveProperty('nothingWasSent', true);
    await expect(noKey.headers.checked(COMPANY, kept)).resolves.toBeUndefined();
  });
});

describe('THE NEXT HEADER, MADE ON THIS DEVICE FROM PROOFS IT CHECKED', () => {
  it('makes a header from the leaves the service proves against the head this device checked, which the next check passes', async () => {
    const c = await aCompanyOf(3);
    const e = signManifestEntry(COMPANY, person('p0', 3, '7f'), A.secret);
    c.entries.set(entryIdOf(e), e);
    /* RED WHEN: the older leaves the service proves with are not used - the rolled-back check cannot walk the record's chain. */
    const made = (await treeHeaderHere(
      {
        accountId: COMPANY,
        tree: c.service,
        signingSecret: A.secret,
        tag: tagInATest(A.secret as Hex),
        held: HELD_IN_A_TEST,
        at: new Date('2026-10-10T00:00:00Z')
      },
      c.head,
      [e]
    ))!;
    expect(made.header.seq).toBe(3);
    expect(made.header.changes[0]!.prior!.version).toBe(2);
    await c.land(made.header);
    /* RED WHEN: the header made here does not pass the check every other device makes. */
    expect((await fullCheckHere(doorsOf(c, checkedHeadsInMemory()))).stop).toBeNull();
  });
  it('refuses to make one from leaves that do not prove into the root it follows, or a root the service does not keep', async () => {
    const c = await aCompanyOf(2);
    const e = signManifestEntry(COMPANY, person('p0', 2, '7f'), A.secret);
    const lying: TreeService = {
      ...c.service,
      proofs: async (company, ask) => ({ ...(await c.service.proofs(company, ask))!, records: [null] })
    };
    const doors = {
      accountId: COMPANY,
      tree: lying,
      signingSecret: A.secret,
      held: HELD_IN_A_TEST,
      at: new Date(),
      tag: tagInATest(A.secret)
    };
    /* RED WHEN: a header is made on leaves the service swapped - it would anchor a record back to an older version. */
    await expect(treeHeaderHere(doors, c.head, [e])).rejects.toThrow(/do not make the root the anchor holds/u);
    await expect(
      treeHeaderHere({ ...doors, tree: { ...c.service, proofs: async () => null } }, c.head, [e])
    ).rejects.toThrow(/keeps no header/u);
  });
});
