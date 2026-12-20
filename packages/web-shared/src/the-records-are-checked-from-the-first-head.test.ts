// The full check of a company's records from the first header, once per device, keeping only the heads, so a check
// cut short carries on from where it stopped.
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';

import { type Hex, newSigningKeypair } from '../../../src/core/crypto.js';
import { entryIdOf, type ManifestEntryBody, signManifestEntry } from '../../../src/midnight/record-manifest.js';
import { GENESIS, signTreeHeader, type TreeHeader } from '../../../src/midnight/record-tree.js';
import { bodyField } from '../../../src/testing/answer-body.js';
import {
  aTreeCompany,
  headsByTheAccount,
  HELD_IN_A_TEST,
  tagInATest
} from '../../../src/testing/record-tree-double.js';
import type { TreeService } from './record-entered-here.js';
import { type FullCheckDoors, fullCheckHere, treeHeaderHere } from './records-anchored-here.js';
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
  /** A database whose every write to the heads is undone as it is made: what a browser does when a large write fails. */
  const failingWrites = (f: IDBFactory): IDBFactory => {
    const open = f.open.bind(f);
    return Object.assign(Object.create(f), {
      open: (name: string, version?: number) => {
        const req = open(name, version);
        req.addEventListener('success', () => {
          const db = req.result;
          const transaction = db.transaction.bind(db);
          db.transaction = (stores: string | string[], mode?: IDBTransactionMode) => {
            const tx = transaction(stores, mode);
            if (mode === 'readwrite') {
              const objectStore = tx.objectStore.bind(tx);
              tx.objectStore = (n: string) => {
                const st = objectStore(n);
                if (n !== 'checked-heads') return st;
                const put = st.put.bind(st);
                st.put = (v: unknown, k?: IDBValidKey) => {
                  const r = put(v, k);
                  tx.abort();
                  return r;
                };
                return st;
              };
            }
            return tx;
          };
        });
        return req;
      }
    });
  };
  it('keeps the heads per company, read back as written by a fresh read of the same database, and nothing for another company', async () => {
    const db = new IDBFactory();
    await treeKeptHere(db).checked.write(COMPANY, heads(2));
    await treeKeptHere(db).checked.write(COMPANY, heads(3));
    /* RED WHEN: what was kept is not read back from the device's database, on a fresh read. */
    expect(await treeKeptHere(db).checked.read(COMPANY)).toEqual(heads(3));
    expect(await treeKeptHere(db).checked.read('acct_other')).toBeNull();
  });
  it('keeps one row for each unnamed note, holding what it was last looked for in, overwritten by the next look', async () => {
    const db = new IDBFactory();
    await treeKeptHere(db).unnamed.keep(COMPANY, ['v:n1', 'v:n2'], 'ada:1:1:0:1');
    /* RED WHEN: a note kept is not read back, or is read back for another note or another company. */
    expect(await treeKeptHere(db).unnamed.lookedIn(COMPANY, ['v:n1', 'v:n2', 'v:n3'])).toEqual([
      'ada:1:1:0:1',
      'ada:1:1:0:1',
      null
    ]);
    await treeKeptHere(db).unnamed.keep(COMPANY, ['v:n1'], 'ada:2:1:0:1');
    /* RED WHEN: a later look adds a row beside the first rather than overwriting it. */
    expect(await treeKeptHere(db).unnamed.lookedIn(COMPANY, ['v:n1', 'v:n2'])).toEqual(['ada:2:1:0:1', 'ada:1:1:0:1']);
    expect(await treeKeptHere(db).unnamed.lookedIn('acct_other', ['v:n1'])).toEqual([null]);
  });
  it('KEEPS THE HEADS IT CHECKED LAST WHOLE, FOR A RECOVERY RESUMING FROM ONE, AND DROPS ANY THAT ARE NOT HEADS CHECKED', async () => {
    const db = new IDBFactory();
    const two = heads(2);
    const recent = [two.fromZero!, { ...two.latest, seq: two.latest.seq + 1 }].map((h) => ({ ...h }));
    await treeKeptHere(db).checked.write(COMPANY, { ...two, recent });
    /* RED WHEN: the heads checked last are not kept whole - a device that checked a batch a recovery gave up stops at it for good. */
    expect((await treeKeptHere(db).checked.read(COMPANY))?.recent).toEqual(recent);
    // A kept head of a shape the type refuses, written as a browser's own store could hold it.
    const store = treeKeptHere(db).checked;
    await Reflect.apply(store.write, store, [COMPANY, { ...two, recent: [{ seq: 'x' }] }]);
    /* RED WHEN: a kept head that is not one is believed, and a recovery followed from it. */
    expect((await treeKeptHere(db).checked.read(COMPANY))?.recent).toBeUndefined();
    expect((await treeKeptHere(db).checked.read(COMPANY))?.latest).toEqual(two.latest);
  });
  it('keeps where a device new to the company started, and the heads from it; a check from the first in their place writes every row again', async () => {
    const db = new IDBFactory();
    const started: CheckedHeads = {
      ...heads(1500),
      fromZero: null,
      base: 900,
      from: { by: 'vouched', seq: 900, head: head(901), run: 'ee'.repeat(32), at: 1_800_000_000_000 },
      before: [{ from: 10, heads: [head(7010), head(7011)], tied: { seq: 12, head: head(7012) } }]
    };
    await treeKeptHere(db).checked.write(COMPANY, started);
    /* RED WHEN: where the device started, the seq its heads start from, or the heads before it it found, are not kept, or not read back. */
    expect(await treeKeptHere(db).checked.read(COMPANY)).toEqual(started);
    /* RED WHEN: heads before the start kept otherwise than whole are believed: a run with a head that is not one, or tied before its own end. */
    for (const bad of [
      { from: 10, heads: ['zz'], tied: { seq: 12, head: head(7012) } },
      { from: 10, heads: [head(7010), head(7011)], tied: { seq: 10, head: head(7012) } }
    ]) {
      // Heads kept before of shapes the type refuses, written as a browser's own store could hold them.
      const store = treeKeptHere(db).checked;
      await Reflect.apply(store.write, store, [COMPANY, { ...started, before: [bad] }]);
      const { before: _dropped, ...rest } = started;
      expect(await treeKeptHere(db).checked.read(COMPANY)).toEqual(rest);
    }
    /* RED WHEN: a check from the first written in its place keeps the rows the started heads wrote - other heads under the same seqs. */
    await treeKeptHere(db).checked.write(COMPANY, started);
    expect(await treeKeptHere(db).checked.read(COMPANY)).toEqual(started);
    /* RED WHEN: a write that began before another on this device checked a newer head puts the older latest back. */
    const older = {
      ...started,
      latest: { ...started.latest, seq: started.latest.seq - 1, head: head(9999) },
      before: [{ from: 20, heads: [head(7020)], tied: { seq: 21, head: head(7021) } }]
    };
    await treeKeptHere(db).checked.write(COMPANY, older);
    expect(await treeKeptHere(db).checked.read(COMPANY)).toEqual({
      ...started,
      before: [...started.before!, ...older.before]
    });
    await treeKeptHere(db).checked.write(COMPANY, started);
    const whole = { ...heads(1600), heads: Array.from({ length: 1600 }, (_, i) => head(i + 5000)) };
    await treeKeptHere(db).checked.write(COMPANY, whole);
    expect(await treeKeptHere(db).checked.read(COMPANY)).toEqual(whole);
    /* RED WHEN: a start is written back over a check from the first. */
    await treeKeptHere(db).checked.write(COMPANY, started);
    expect(await treeKeptHere(db).checked.read(COMPANY)).toEqual(whole);
  });
  it('keeps more heads than one row holds, a row at a time, and reads every one back in order', async () => {
    const db = new IDBFactory();
    await treeKeptHere(db).checked.write(COMPANY, heads(1500));
    await treeKeptHere(db).checked.write(COMPANY, heads(2100));
    /* RED WHEN: a head past the first row is lost, read out of order, or the rows written again drop one. */
    expect(await treeKeptHere(db).checked.read(COMPANY)).toEqual(heads(2100));
  });
  it('A WRITE THAT FAILS THROWS AWAY NOTHING KEPT BEFORE IT, AND REFUSES NOTHING: THE CHECK CARRIES ON FROM WHAT WAS KEPT', async () => {
    const db = new IDBFactory();
    await treeKeptHere(db).checked.write(COMPANY, heads(2));
    /* RED WHEN: a failed write throws, or leaves less than was kept before it, or keeps a count of heads it did not keep - the check would run from the first batch again. */
    await expect(treeKeptHere(failingWrites(db)).checked.write(COMPANY, heads(5))).resolves.toBeUndefined();
    expect(await treeKeptHere(db).checked.read(COMPANY)).toEqual(heads(2));
  });
  it('a browser with no database keeps nothing and refuses nothing: the check runs from the first again', async () => {
    class Blocked extends IDBFactory {
      override open(): IDBOpenDBRequest {
        throw new Error('blocked');
      }
    }
    const none = new Blocked();
    await treeKeptHere(none).checked.write(COMPANY, heads(1));
    expect(await treeKeptHere(none).checked.read(COMPANY)).toBeNull();
    expect(await treeKeptHere(none).headers.at(COMPANY, 0)).toEqual([]);
  });
  it('keeps every header it signed and the last one it checked, with their entries and older leaves, read back by batch', async () => {
    const c = await aCompanyOf(3);
    const db = new IDBFactory();
    const keptOf = (h: TreeHeader): KeptHeader => ({
      header: h,
      entries: h.changes.map((ch) => c.entries.get(ch.leaf.entryId)!),
      leaves: []
    });
    await treeKeptHere(db).headers.signed(COMPANY, keptOf(c.headers[1]!));
    /* A second header this device signed at the same batch - one that lost a race - is kept beside the first. */
    const loser = signTreeHeader({ ...c.headers[1]!, at: '2026-10-11T00:00:00.000Z' }, A.secret);
    await treeKeptHere(db).headers.signed(COMPANY, keptOf(loser));
    await treeKeptHere(db).headers.checked(COMPANY, keptOf(c.headers[2]!));
    await treeKeptHere(db).headers.checked(COMPANY, keptOf(c.headers[1]!));
    /* RED WHEN: a header kept is not read back by its batch, or the last checked does not replace the one checked before it. */
    expect((await treeKeptHere(db).headers.at(COMPANY, 1)).map((k) => k.header)).toEqual([
      c.headers[1],
      loser,
      c.headers[1]
    ]);
    expect(await treeKeptHere(db).headers.at(COMPANY, 2)).toEqual([]);
    expect((await treeKeptHere(db).headers.at(COMPANY, 1))[0]!.entries).toEqual(keptOf(c.headers[1]!).entries);
  });
});

describe('A DATABASE A PAGE BEFORE THIS ONE MADE', () => {
  it('A DATABASE A PAGE BEFORE THIS ONE MADE GAINS THE PLACE FOR A RECOVERY WINDOW, KEEPING THE HEADS IT HELD', async () => {
    const db = new IDBFactory();
    const latest = { seq: 0, head: '1a'.repeat(32), root: '2b'.repeat(32), dirVersion: 1 };
    /* The database as a page before this one made it, at its first version, holding one checked head. */
    await new Promise<void>((resolve, reject) => {
      const req = db.open('record-tree-kept', 1);
      req.onupgradeneeded = () => {
        for (const st of ['checked-heads', 'checked-latest', 'kept-headers']) req.result.createObjectStore(st);
      };
      req.onsuccess = () => {
        const tx = req.result.transaction(['checked-heads', 'checked-latest'], 'readwrite');
        tx.objectStore('checked-heads').put([latest.head], `${COMPANY}|${'0'.repeat(12)}`);
        tx.objectStore('checked-latest').put({ latest, fromZero: latest, count: 1 }, COMPANY);
        tx.oncomplete = () => {
          req.result.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
    const window = { head: latest.head, seq: 0, seconds: 3600 };
    await treeKeptHere(db).windows.write(COMPANY, window);
    /* RED WHEN: a database made before the recovery window was kept never gains its place, so no window is kept. */
    expect(await treeKeptHere(db).windows.read(COMPANY)).toEqual(window);
    /* RED WHEN: gaining it loses what the database held before: the heads this device checked at its first version. */
    expect(await treeKeptHere(db).checked.read(COMPANY)).toEqual({ latest, fromZero: latest, heads: [latest.head] });
  });
});

describe('A DATABASE KEPT BEFORE THE KEPT DIRECTORY CHANGES WENT', () => {
  it('LOSES THE PLACE FOR THEM WHEN IT IS UPGRADED, KEEPING WHAT ELSE IT HELD', async () => {
    const db = new IDBFactory();
    const latest = { seq: 0, head: '1a'.repeat(32), root: '2b'.repeat(32), dirVersion: 1 };
    const older = ['checked-heads', 'checked-latest', 'kept-headers', 'kept-recovery-windows', 'kept-unnamed-notes'];
    /* The database as the page before this one left it, at version 4, with its place for kept directory changes. */
    await new Promise<void>((resolve, reject) => {
      const req = db.open('record-tree-kept', 4);
      req.onupgradeneeded = () => {
        for (const st of [...older, 'kept-directory-changes']) req.result.createObjectStore(st);
      };
      req.onsuccess = () => {
        const tx = req.result.transaction(['checked-heads', 'checked-latest', 'kept-directory-changes'], 'readwrite');
        tx.objectStore('checked-heads').put([latest.head], `${COMPANY}|${'0'.repeat(12)}`);
        tx.objectStore('checked-latest').put({ latest, fromZero: latest, count: 1 }, COMPANY);
        tx.objectStore('kept-directory-changes').put({ version: 2 }, COMPANY);
        tx.oncomplete = () => {
          req.result.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
    /* RED WHEN: the upgrade leaves the old place in the database, so it keeps data nothing reads. */
    expect(await treeKeptHere(db).checked.read(COMPANY)).toEqual({ latest, fromZero: latest, heads: [latest.head] });
    const now = await new Promise<{ version: number; stores: string[] }>((resolve, reject) => {
      const req = db.open('record-tree-kept');
      req.onsuccess = () => {
        const opened = { version: req.result.version, stores: [...req.result.objectStoreNames].sort() };
        req.result.close();
        resolve(opened);
      };
      req.onerror = () => reject(req.error);
    });
    expect(now).toEqual({ version: 5, stores: [...older].sort() });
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
