/** A wallet comes to a browser whole or not at all, and never over one its screen did not know of. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { newSecret } from '../keys/derivation.js';
import { type TestBrowser, testBrowser, testPasskey } from './browser-store.test-support.js';
import { openDatabase, runTransaction } from './database.js';
import { OF_THE_BROWSER, walletIdOf, WalletKinds } from './index.js';
import { land } from './landing.js';
import { newlySealed } from './wallet-row.js';

const DB = 'midnight-wallet';
const { names, marks, openLast, pieces, sends } = WalletKinds;
let browser: TestBrowser;
beforeEach(() => {
  browser = testBrowser();
});
afterEach(() => {
  browser.close();
});

const rowOf = (id: string) => browser.raw<Record<string, unknown>>(DB, 'wallets', 'readonly', (s) => s.get(id));
const editRow = async (id: string, over: Record<string, unknown>) => {
  const row = { ...(await rowOf(id)), ...over };
  for (const [name, value] of Object.entries(over)) if (value === undefined) Reflect.deleteProperty(row, name);
  await browser.raw(DB, 'wallets', 'readwrite', (s) => s.put(row, id));
};
const values = (rows: readonly { readonly whole: boolean }[] | null | undefined) =>
  rows?.map((row) => ('value' in row ? row.value : 'not whole'));

describe('landing a wallet', () => {
  it('keeps the root, its key, the public part of its passkeys and its records, and opens it again', async () => {
    const tab = browser.tab();
    await tab.ready();
    const root = newSecret();
    const passkey = testPasskey('a', { signCount: 7, provenBySignIn: true });
    const records = [{ kind: names, sub: ['wallet'], value: 'Mine' }];
    const id = await tab.landWallet({ root, arrived: 'made', passkeys: [passkey], records, seen: [] });

    const row = await rowOf(id);
    /* RED WHEN: what a sign-in moves is kept in the row of the root, or the key can be taken out of the browser. */
    expect(row.passkeys).toEqual([expect.not.objectContaining({ signCount: 7 })]);
    expect(row.passkeys).toEqual([expect.not.objectContaining({ provenBySignIn: true })]);
    expect(row.key).toMatchObject({ extractable: false });

    const other = browser.tab();
    await other.ready();
    expect(other.wallets()).toMatchObject([{ id, state: 'whole', arrived: 'made' }]);
    expect(values(other.of(id).drawn(names))).toEqual(['Mine']);
    expect(values(other.of(OF_THE_BROWSER).drawn(openLast))).toEqual([id]);
    expect(other.passkeysOf(id)).toEqual([passkey]);
    expect(Buffer.from(await other.openRoot(id)).equals(root)).toBe(true);
  });

  it('keeps one of two first wallets made at once, and refuses the other', async () => {
    const [one, two] = [browser.tab(), browser.tab()];
    await Promise.all([one.ready(), two.ready()]);
    const landings = await Promise.allSettled(
      [one, two].map((tab) =>
        tab.landWallet({ root: newSecret(), arrived: 'made', passkeys: [testPasskey('first')], seen: [] })
      )
    );
    /* RED WHEN: the look for a wallet the screen did not know of is made before the transaction. */
    expect(landings.map((l) => l.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(landings.find((l) => l.status === 'rejected')).toMatchObject({ reason: { code: 'unseen' } });
    const [kept] = one.wallets();
    expect(one.wallets()).toHaveLength(1);
    expect((await browser.tab().openRoot(kept?.id ?? '')).length).toBe(32);
  });

  it('lands the same root from two tabs at once, and it still opens', async () => {
    const root = newSecret();
    const [one, two] = [browser.tab(), browser.tab()];
    const ids = await Promise.all(
      [one, two].map((tab) => tab.landWallet({ root, arrived: 'made', passkeys: [testPasskey('first')], seen: [] }))
    );
    /* RED WHEN: a root and a key of two different landings meet in one row. */
    expect(new Set(ids)).toEqual(new Set([walletIdOf(root)]));
    expect(Buffer.from(await browser.tab().openRoot(walletIdOf(root))).equals(root)).toBe(true);
  });

  it('comes back over a wallet that no longer opens, under a new key and with every other record', async () => {
    const tab = browser.tab();
    const root = newSecret();
    const records = [{ kind: names, sub: ['wallet'], value: 'Mine' }];
    const id = await tab.landWallet({ root, arrived: 'made', passkeys: [testPasskey('old')], records, seen: [] });
    await editRow(id, { key: undefined });
    const later = browser.tab();
    await expect(later.openRoot(id).then(() => 'opened')).rejects.toMatchObject({ code: 'unopenable' });
    /* RED WHEN: a read that finds no key makes one, and what the old one sealed is lost for good. */
    expect(await rowOf(id)).not.toHaveProperty('key');
    await later.landWallet({ root, arrived: 'recovered', passkeys: [testPasskey('new')], seen: [] });
    expect(Buffer.from(await later.openRoot(id)).equals(root)).toBe(true);
    /* RED WHEN: a wallet brought back is given a new passkey in the place of those that still open it. */
    expect(later.passkeysOf(id).map((p) => p.credentialId)).toEqual(['old', 'new']);
    expect(later.wallets()).toMatchObject([{ arrived: 'made' }]);
    expect(values(later.of(id).drawn(names))).toEqual(['Mine']);
  });

  it('refuses to land over a row that holds another root, and changes nothing', async () => {
    const tab = browser.tab();
    const [mine, theirs] = [newSecret(), newSecret()];
    const id = await tab.landWallet({ root: mine, arrived: 'made', passkeys: [testPasskey('first')], seen: [] });
    /* The other root, sealed as this wallet's own row would be. */
    await editRow(id, await newlySealed(theirs, id));
    const before = await rowOf(id);
    await expect(tab.landWallet({ root: mine, arrived: 'made', seen: [id] })).rejects.toMatchObject({
      code: 'damaged'
    });
    expect((await rowOf(id)).root).toEqual(before.root);
    /* RED WHEN: a root whose fingerprint is not the id it is kept under is handed out as that wallet. */
    await expect(
      browser
        .tab()
        .openRoot(id)
        .then(() => 'opened')
    ).rejects.toMatchObject({ code: 'damaged' });
  });

  it('writes over no row of a newer version', async () => {
    const tab = browser.tab();
    const root = newSecret();
    const id = await tab.landWallet({ root, arrived: 'made', passkeys: [testPasskey('first')], seen: [] });
    await editRow(id, { v: 2 });
    await expect(tab.landWallet({ root, arrived: 'made', seen: [id] })).rejects.toMatchObject({ code: 'newer' });
    await expect(tab.openRoot(id).then(() => 'opened')).rejects.toMatchObject({ code: 'newer' });
    await expect(tab.keepPasskey(id, testPasskey('a'))).rejects.toMatchObject({ code: 'newer' });
    await expect(tab.forgetWallet(id)).rejects.toMatchObject({ code: 'newer' });
    expect((await rowOf(id)).v).toBe(2);
  });

  it('meets each row that comes by its own kind, in the one transaction', async () => {
    const tab = browser.tab();
    const root = newSecret();
    const plan = (rebuiltAt: number, holder: string) => ({
      threshold: 2,
      rebuiltAt,
      pieces: [holder, `${holder} too`].map((place) => ({ holder: place, label: place, lastVerified: null }))
    });
    const mark = (counter: number) => ({ kind: marks, sub: ['me'], value: { counter, digest: String(counter) } });
    const name = (value: string) => ({ kind: names, sub: ['wallet'], value });
    const bring = (seen: readonly string[], records: Parameters<typeof tab.landWallet>[0]['records']) =>
      tab.landWallet({
        root,
        arrived: 'made',
        passkeys: [testPasskey('first')],
        seen,
        ...(records === undefined ? {} : { records })
      });
    const id = await bring([], [mark(5), name('Here'), { kind: pieces, value: plan(10, 'paper') }]);
    await bring([id], [mark(3), name('Coming'), { kind: pieces, value: plan(20, 'drive') }]);
    /* RED WHEN: a bundle lowers a mark, renames a wallet, or loses the pieces that still work. */
    expect(values(tab.of(id).drawn(marks))).toEqual([{ counter: 5, digest: '5' }]);
    expect(values(tab.of(id).drawn(names))).toEqual(['Here']);
    expect(values(tab.of(id).drawn(pieces))).toMatchObject([
      { rebuiltAt: 20, superseded: [{ rebuiltAt: 10, supersededAt: 20 }] }
    ]);
    await bring([id], [mark(8)]);
    expect(values(tab.of(id).drawn(marks))).toEqual([{ counter: 8, digest: '8' }]);
  });

  it('takes a row that was read by the name it was kept under, also in another browser', async () => {
    const tab = browser.tab();
    const root = newSecret();
    const mark = { kind: marks, sub: ['me'], value: { counter: 5, digest: '5' } };
    const id = await tab.landWallet({
      root,
      arrived: 'made',
      passkeys: [testPasskey('first')],
      records: [mark],
      seen: []
    });
    const [found = []] = await tab.of(id).read([{ kind: marks, under: [] }]);
    const records = found.flatMap((row) =>
      row.whole ? [{ kind: marks, stored: row.sub, value: row.value, until: row.until }] : []
    );
    const elsewhere = testBrowser();
    const there = elsewhere.tab();
    await there.landWallet({ root, arrived: 'paired', passkeys: [testPasskey('again')], records, seen: [] });
    /* RED WHEN: the row lands under the digest of a digest, and the person's mark is made a second time beside it. */
    expect(await there.of(id).read([mark])).toEqual([found]);
    /* One that does not open can still be let go, by the only name it has. */
    await tab.of(id).change([{ kind: marks, under: [] }], ([rows = []]) => ({
      drop: rows.map((row) => ({ kind: marks, stored: row.sub })),
      answer: undefined
    }));
    expect(tab.of(id).drawn(marks)).toEqual([]);
    elsewhere.close();
  });

  it('keeps the passkeys its row has when it says nothing of them, though this tab never held them', async () => {
    const root = newSecret();
    const id = await browser.tab().landWallet({ root, arrived: 'made', passkeys: [testPasskey('a')], seen: [] });
    const other = browser.tab();
    await other.landWallet({ root, arrived: 'recovered', seen: [id] });
    /* RED WHEN: passkeys are removed by a landing that only left them out. */
    expect(other.passkeysOf(id)).toMatchObject([{ credentialId: 'a' }]);
  });

  it('puts nothing of a forgotten wallet back when the forget is heard between two tries', async () => {
    const [one, two] = [browser.tab(), browser.tab()];
    const root = newSecret();
    const id = await one.landWallet({ root, arrived: 'made', passkeys: [testPasskey('a')], seen: [] });
    await two.landWallet({ root: newSecret(), arrived: 'made', passkeys: [testPasskey('first')], seen: [id] });
    await two.openRoot(id);
    /* The forget falls after the row was read and before the transaction that writes it. */
    const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, 'decrypt').mockImplementationOnce(async (...args) => {
      const plain = await decrypt(...args);
      await one.forgetWallet(id);
      await vi.waitFor(() => {
        expect(two.standing().forgotten).toContain(id);
      });
      return plain;
    });
    /* RED WHEN: a landing takes what the tab held before the forget, and with it skips the look at the other wallets. */
    await expect(
      two.landWallet({ root, arrived: 'made', passkeys: [testPasskey('first')], seen: [id] })
    ).rejects.toMatchObject({
      code: 'unseen'
    });
    expect(await rowOf(id)).toBeUndefined();
  });

  it('marks the wallet it takes the place of', async () => {
    const tab = browser.tab();
    const old = await tab.landWallet({
      root: newSecret(),
      arrived: 'made',
      passkeys: [testPasskey('first')],
      seen: []
    });
    const id = await tab.landWallet({
      root: newSecret(),
      arrived: 'made',
      passkeys: [testPasskey('first')],
      seen: [old],
      replaces: old
    });
    expect(tab.wallets().find((w) => w.id === old)?.replacedBy).toBe(id);
    expect((await tab.openRoot(old)).length).toBe(32);
  });
});

it('writes nothing over a row that is no longer the one that was compared', async () => {
  const tab = browser.tab();
  const root = newSecret();
  const id = await tab.landWallet({ root, arrived: 'made', passkeys: [testPasskey('a')], seen: [] });
  const db = await openDatabase(() => browser.factory, { name: DB });
  const sealed = await newlySealed(root, id);
  const ready = { landing: { root, arrived: 'made' as const, seen: [id] }, owner: { id, key: null }, sealed };
  for (const before of [undefined, { ...(await rowOf(id)), ...(await newlySealed(root, id)) }]) {
    const landed = await runTransaction<boolean>(db, ['wallets', 'records'], 'readwrite', {}, (step) => {
      land(step, { ...ready, before, still: null, wasGone: false }, step.done);
    });
    /* RED WHEN: a landing takes the place of a root it never looked at. */
    expect(landed).toBe(false);
  }
  db.close();
  expect((await rowOf(id)).passkeys).toHaveLength(1);
});

describe('a wallet open in a tab whose row was spoiled', () => {
  const SPOILED: readonly (readonly [string, Record<string, unknown>])[] = [
    ['with nothing left in it', { v: 1 }],
    ['with an empty list of passkeys', { v: 1, passkeys: [] }],
    ['with only its list of passkeys unreadable', { passkeys: [{ credentialId: 5 }] }],
    ['with only its list of passkeys emptied', { passkeys: [] }]
  ];
  it.each(SPOILED)('%s, is still known by its passkeys, and is kept again with them', async (_, spoiled) => {
    const tab = browser.tab();
    const root = newSecret();
    const id = await tab.landWallet({ root, arrived: 'made', passkeys: [testPasskey('a')], seen: [] });
    const row = 'v' in spoiled ? spoiled : { ...(await rowOf(id)), ...spoiled };
    await browser.raw(DB, 'wallets', 'readwrite', (s) => s.put(row, id));
    const name = { kind: names, sub: ['wallet'] };
    await tab.of(id).change([name], () => ({ put: [{ ...name, value: 'Rent' }], answer: undefined }));
    /* RED WHEN: the tab that holds the last copy forgets the passkey that may keep it. */
    expect(tab.passkeysOf(id)).toMatchObject([{ credentialId: 'a' }]);
    await tab.landWallet({ root, arrived: 'made', seen: [] });
    const later = browser.tab();
    expect(Buffer.from(await later.openRoot(id)).equals(root)).toBe(true);
    /* RED WHEN: a wallet is kept again as its spoiled row says, with no passkey that opens it. */
    expect(later.passkeysOf(id)).toMatchObject([{ credentialId: 'a' }]);
  });
});

describe('a wallet that no passkey would open', () => {
  it('is not kept, and nothing is written', async () => {
    const tab = browser.tab();
    /* RED WHEN: a person is told that their wallet is kept, and nothing opens it. */
    await expect(tab.landWallet({ root: newSecret(), arrived: 'made', passkeys: [], seen: [] })).rejects.toMatchObject({
      code: 'no-passkey'
    });
    expect(tab.wallets()).toEqual([]);
  });

  it('is not kept again over a spoiled row by a tab that knows none', async () => {
    const root = newSecret();
    const id = await browser.tab().landWallet({ root, arrived: 'made', passkeys: [testPasskey('a')], seen: [] });
    await browser.raw(DB, 'wallets', 'readwrite', (s) => s.put({ v: 1 }, id));
    const other = browser.tab();
    await expect(other.landWallet({ root, arrived: 'recovered', seen: [id] })).rejects.toMatchObject({
      code: 'no-passkey'
    });
    expect(await rowOf(id)).toEqual({ v: 1 });
  });

  it.each(['recovered', 'paired'] as const)('is not kept when it is %s either', async (arrived) => {
    const tab = browser.tab();
    /* RED WHEN: a wallet comes back first and its passkey after, and a tab closed between leaves one that nothing opens. */
    await expect(tab.landWallet({ root: newSecret(), arrived, passkeys: [], seen: [] })).rejects.toMatchObject({
      code: 'no-passkey'
    });
    expect(tab.wallets()).toEqual([]);
  });
});

describe('adding a passkey', () => {
  it('keeps both when two tabs each add one', async () => {
    const [one, two] = [browser.tab(), browser.tab()];
    const id = await one.landWallet({ root: newSecret(), arrived: 'made', passkeys: [testPasskey('first')], seen: [] });
    await Promise.all([one.keepPasskey(id, testPasskey('a')), two.keepPasskey(id, testPasskey('b'))]);
    const last = browser.tab();
    await last.ready();
    expect(
      last
        .passkeysOf(id)
        .map((p) => p.credentialId)
        .sort()
    ).toEqual(['a', 'b', 'first']);
  });

  it('leaves the root and key of a landing made meanwhile', async () => {
    const [one, two] = [browser.tab(), browser.tab()];
    const root = newSecret();
    const id = await one.landWallet({ root, arrived: 'made', passkeys: [testPasskey('first')], seen: [] });
    await Promise.all([
      two.landWallet({ root, arrived: 'recovered', seen: [id] }),
      one.keepPasskey(id, testPasskey('a'))
    ]);
    /* RED WHEN: a passkey is added by writing back a whole row read earlier. */
    await one.keepPasskey(id, testPasskey('a', { signCount: 4 }));
    expect(Buffer.from(await browser.tab().openRoot(id)).equals(root)).toBe(true);
    expect(one.passkeysOf(id)).toMatchObject([{ credentialId: 'first' }, { credentialId: 'a', signCount: 4 }]);
  });

  it('is refused for a wallet that is not here', async () => {
    const tab = browser.tab();
    await expect(tab.keepPasskey('nobody', testPasskey('a'))).rejects.toMatchObject({ code: 'gone' });
    expect(await rowOf('nobody')).toBeUndefined();
  });

  it('is judged apart from a bad entry beside it, which is said and left as it was', async () => {
    const tab = browser.tab();
    const root = newSecret();
    const id = await tab.landWallet({ root, arrived: 'made', passkeys: [testPasskey('good')], seen: [] });
    const { passkeys } = await rowOf(id);
    await editRow(id, { passkeys: [{ credentialId: 5 }, ...(Array.isArray(passkeys) ? passkeys : [])] });
    const later = browser.tab();
    await later.ready();
    /* RED WHEN: one unreadable passkey makes the wallet read as damaged, or vanishes unsaid. */
    expect(later.wallets()).toMatchObject([{ state: 'whole', passkeysDamaged: 1 }]);
    expect(later.passkeysOf(id).map((p) => p.credentialId)).toEqual(['good']);
    expect(Buffer.from(await later.openRoot(id)).equals(root)).toBe(true);
    await later.keepPasskey(id, testPasskey('more'));
    expect((await rowOf(id)).passkeys).toHaveLength(3);
  });

  it('counts from nothing, unproven and not known to be copied, without a readable record of its use', async () => {
    const tab = browser.tab();
    const passkeys = [testPasskey('a', { signCount: 9, provenBySignIn: true, backedUpNow: true })];
    const id = await tab.landWallet({ root: newSecret(), arrived: 'made', passkeys, seen: [] });
    await browser.raw(DB, 'records', 'readwrite', (s) => s.clear());
    const later = browser.tab();
    await later.ready();
    expect(later.passkeysOf(id)).toMatchObject([{ signCount: 0, provenBySignIn: false, backedUpNow: false }]);
  });

  it('opens the wallet with every one of its records damaged', async () => {
    const tab = browser.tab();
    const root = newSecret();
    const records = [{ kind: sends, sub: ['x'], value: {}, until: Date.now() + 1 }];
    const id = await tab.landWallet({ root, arrived: 'made', passkeys: [testPasskey('a')], records, seen: [] });
    const keys = await browser.raw(DB, 'records', 'readonly', (s) => s.getAllKeys());
    for (const key of keys) await browser.raw(DB, 'records', 'readwrite', (s) => s.put('nonsense', key));
    const later = browser.tab();
    expect(Buffer.from(await later.openRoot(id)).equals(root)).toBe(true);
    expect(later.passkeysOf(id)).toHaveLength(1);
    /* RED WHEN: a row that cannot be read is told as no row. */
    expect(later.of(id).drawn(sends)).toMatchObject([{ whole: false, why: { code: 'damaged' } }]);
  });
});
