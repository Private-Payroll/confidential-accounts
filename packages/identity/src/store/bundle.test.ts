/** What a wallet takes with it to another browser, and what it takes from a file into itself. */
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { IDBObjectStore } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { newSecret, type Secret, secretFromWords } from '../keys/derivation.js';
import { fromBase64Url } from '../passkey/bytes.js';
import { type TestBrowser, testBrowser, testPasskey } from './browser-store.test-support.js';
import {
  bundleOf,
  type BundleRefusal,
  type Kind,
  recordsFileOf,
  rowsIn,
  type RowToKeep,
  staysBehind,
  takeIn,
  walletIdOf,
  WalletKinds,
  type WalletStore
} from './index.js';
import { sealBytes } from './seal-row.js';
import { savedFileKeyFrom } from './wallet-row.js';

const product = <const K extends Partial<Kind>>(name: string, more: K) => ({
  name: `product/${name}`,
  version: 1,
  kept: 'sealed-by-its-owner' as const,
  drawn: false,
  ...more
});
const coin = product('coin', { atForget: 'stays', leaves: { by: 'file' } });
const onItsWay = product('on-its-way', { atForget: 'until-its-day', leaves: { by: 'never', isMissed: true } });
const secret = product('secret', { kept: 'sealed', atForget: 'stays', leaves: { by: 'never', isMissed: true } });
const kinds: readonly Kind[] = [coin, onItsWay, secret];

const browsers: TestBrowser[] = [];
afterEach(() => {
  for (const browser of browsers.splice(0)) browser.close();
});

/** A wallet open in a browser of its own, with these records. */
async function opened(root: Secret, records: readonly RowToKeep[] = [], more: readonly Kind[] = kinds) {
  const browser = testBrowser();
  browsers.push(browser);
  const tab = browser.tab({ kinds: more });
  const id = await tab.landWallet({ root, arrived: 'made', passkeys: [testPasskey('first')], records, seen: [] });
  return { browser, tab, id };
}
const valueIn = async (tab: WalletStore, id: string, kind: Kind, sub: readonly string[] = []): Promise<unknown> => {
  const [found] = await tab.of(id).read([{ kind, sub }]);
  const row = found?.[0];
  return row?.whole === true ? row.value : undefined;
};
const refusal = (code: BundleRefusal, walletId: string | null = null) =>
  expect.objectContaining({ name: 'BundleRefused', code, walletId });

/** What a bundle holds, as whoever has the root can open and write it. */
const packed = async (held: object, version = 1): Promise<Uint8Array> => {
  const { body } = new Response(JSON.stringify(held));
  const bytes = await new Response(body?.pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer();
  return concatBytes(Uint8Array.of(version), new Uint8Array(bytes));
};
const forged = async (root: Secret, rows: readonly object[], more: { bundle?: number; file?: number } = {}) => {
  const head = `midnight-wallet-records ${more.file ?? 1} ${walletIdOf(root)}\n`;
  const bytes = await packed({ at: 1, unread: 0, rows }, more.bundle);
  const { iv, body } = sealBytes(savedFileKeyFrom(root), head, bytes);
  return concatBytes(utf8ToBytes(head), iv, body);
};

const NAMES = { wallet: 'Company', accounts: { 1: 'Rent' } };
const pieceAt = (which: number, holder: string) => ({ which, holder, label: holder, lastVerified: null });
const PLAN = {
  setId: 'x',
  threshold: 2,
  rebuiltAt: 5,
  pieces: [pieceAt(1, 'safe'), pieceAt(2, 'drive')],
  superseded: []
};
const PROFILE = {
  schema: 'midnight-identity/profile/v1',
  held: [],
  grants: [],
  updatedAt: 5,
  more: { $bytes: 'a name a person gave', $: 1 }
};
const BAD_PLAN = { ...PLAN, superseded: [7] };
const BAD_DETAILS = { schema: PROFILE.schema, held: [], grants: [7], updatedAt: 5 };
const mark = (counter: number) => ({ person: 'p', counter, digest: 'd' });

describe('a file of records', () => {
  it('brings names, details, places of pieces and coins to an empty browser that has the words', async () => {
    const root = newSecret();
    const sealed = { iv: Uint8Array.of(1, 2), body: Uint8Array.of(250, 0) };
    const old = await opened(root, [
      { kind: WalletKinds.names, value: { ...NAMES, lastUsed: 1 } },
      { kind: WalletKinds.profile, value: PROFILE },
      { kind: WalletKinds.pieces, value: PLAN },
      { kind: coin, sub: ['vault', 'one'], value: sealed }
    ]);
    const { bytes, unread } = await recordsFileOf(old.tab, root);
    expect(unread).toBe(0);
    const now = await opened(root);
    const { taken, leftOut } = await takeIn(now.tab, root, bytes);
    expect(leftOut).toBe(0);
    expect(taken.map(({ kind, met }) => [kind, met])).toEqual([
      ['names', 'new'],
      ['pieces', 'new'],
      ['profile', 'new'],
      ['product/coin', 'new']
    ]);
    expect(await valueIn(now.tab, now.id, WalletKinds.names)).toEqual(NAMES);
    /* RED WHEN: a person's own words for a field are read as something else, or a sealed row comes back altered. */
    expect(await valueIn(now.tab, now.id, WalletKinds.profile)).toEqual(PROFILE);
    expect(await valueIn(now.tab, now.id, WalletKinds.pieces)).toEqual(PLAN);
    expect(await valueIn(now.tab, now.id, coin, ['vault', 'one'])).toEqual(sealed);
    /* RED WHEN: a screen that is open does not show the names until it is loaded again. */
    expect(now.tab.of(now.id).drawn(WalletKinds.names)).toHaveLength(1);
  });

  it('that was saved long ago still opens in an empty browser once the words are typed', async () => {
    /* A file as it was first written, of a published test phrase. */
    const file = [
      'bWlkbmlnaHQtd2FsbGV0LXJlY29yZHMgMSBUOFFDU2RFVll1YwoI7E7cyk6VAfqUOc6GFVgFPNcQITo7icRglGrF9G',
      'Tx45HH5t9v-1Mq7eAHITto2T_Ol-E-13PjsgTwHJLs8P_94by9MZ1gFC_-V-UiyuNRZq0gQQPJwXGX8CyN3sl7ghDm',
      '0gO3TgutiKRvYiIY5cs0NtapJEBZkHLNqKPP0Yr3zNne_ac4B3fD0Pb5Rs1_vPK_K4uPXidSGnAPAFDQpWrzAe2C2P',
      '6zqu0LPjfaX2aBOj-By9oi2_drYqVg9udazgJT96SEh0qLeXL2fzvL78DIrLLS76mq8qXIMxysj6i9AMWww0X92Q'
    ].join('');
    const root = secretFromWords(`${'abandon '.repeat(23)}art`);
    const { tab, id } = await opened(root);
    /* RED WHEN: a change of the format, the key or its label leaves the files that people keep unopenable. */
    await takeIn(tab, root, fromBase64Url(file));
    expect(await valueIn(tab, id, WalletKinds.names)).toEqual(NAMES);
    expect(await valueIn(tab, id, WalletKinds.profile)).toEqual(PROFILE);
  });

  it('undoes nothing that is here, however old it is', async () => {
    const root = newSecret();
    const lost = { ...PLAN, pieces: [{ ...pieceAt(1, 'safe'), mark: { lost: true, at: 9 } }, pieceAt(2, 'drive')] };
    const before = await opened(root, [
      { kind: WalletKinds.names, value: NAMES },
      { kind: WalletKinds.profile, value: { ...PROFILE, more: 'old' } },
      { kind: WalletKinds.pieces, value: PLAN },
      { kind: coin, sub: ['one'], value: 'old' }
    ]);
    const { bytes } = await recordsFileOf(before.tab, root);
    const here = [
      { kind: WalletKinds.names, value: { wallet: 'Renamed', accounts: { 1: 'New rent' }, lastUsed: 1 } },
      { kind: WalletKinds.profile, value: { ...PROFILE, more: 'new' } },
      { kind: WalletKinds.pieces, value: lost },
      { kind: coin, sub: ['one'], value: 'new' }
    ];
    const now = await opened(root, here);
    const { taken } = await takeIn(now.tab, root, bytes);
    /* RED WHEN: a piece marked lost, a new name or new details go back to what they were on the day of the file. */
    for (const { kind, value } of here.slice(0, 3))
      expect(await valueIn(now.tab, now.id, kind)).toMatchObject(Object(value));
    expect(taken.find(({ kind }) => kind === 'profile')?.met).toBe('stayed');
    /* RED WHEN: a coin that does not open here is said to be the one that the file has. */
    expect(taken.find(({ kind }) => kind === 'product/coin')?.met).toBe('differs');
    expect(await valueIn(now.tab, now.id, coin, ['one'])).toBe('new');
  });

  it.each([
    ['a mark of saved keys', { kind: 'marks', v: 1, sub: ['p'], value: mark(99) }, 'damaged'],
    ['a payment on its way', { kind: 'sends', v: 2, sub: ['p'], value: {}, until: 1 }, 'damaged'],
    ['that the words were kept', { kind: 'words', v: 1, sub: [], value: { at: 1 } }, 'damaged'],
    ['a passkey', { kind: 'passkey-use', v: 1, sub: ['a'], value: {} }, 'damaged'],
    ['a secret of a product', { kind: 'product/secret', v: 1, sub: ['a'], value: {} }, 'damaged'],
    ['a day on a row that has none', { kind: 'names', v: 1, sub: [], value: NAMES, until: 5 }, 'damaged'],
    ['a plan with an older set that cannot be read', { kind: 'pieces', v: 1, sub: [], value: BAD_PLAN }, 'damaged'],
    ['details that cannot be read', { kind: 'profile', v: 1, sub: [], value: BAD_DETAILS }, 'damaged'],
    ['a kind not known here', { kind: 'later', v: 1, sub: [], value: 1 }, 'newer'],
    ['a row of a later version', { kind: 'names', v: 2, sub: [], value: NAMES }, 'newer']
  ] as const)('that holds %s is refused whole, also when somebody with the root wrote it', async (_, row, code) => {
    const root = newSecret();
    const { tab, id } = await opened(root, [{ kind: WalletKinds.marks, sub: ['p'], value: mark(3) }]);
    const file = await forged(root, [{ kind: 'names', v: 1, sub: [], value: NAMES }, row]);
    /* RED WHEN: a forged mark shuts its person out of their saved keys, or half of a refused file is kept. */
    await expect(takeIn(tab, root, file)).rejects.toEqual(refusal(code));
    expect(await valueIn(tab, id, WalletKinds.marks, ['p'])).toEqual(mark(3));
    expect(await valueIn(tab, id, WalletKinds.names)).toBeUndefined();
  });

  it('of another wallet is refused by the name of that wallet, and one altered, cut short or not ours by what it is', async () => {
    const [root, other] = [newSecret(), newSecret()];
    const { tab } = await opened(root, [{ kind: WalletKinds.names, value: NAMES }]);
    const theirs = await opened(other);
    const { bytes } = await recordsFileOf(tab, root);
    await expect(takeIn(theirs.tab, other, bytes)).rejects.toEqual(refusal('another-wallet', walletIdOf(root)));
    /* One that says it is this wallet's own is still sealed for the other. */
    const start = bytes.indexOf(10) + 1;
    const renamed = concatBytes(utf8ToBytes(`midnight-wallet-records 1 ${walletIdOf(other)}\n`), bytes.slice(start));
    await expect(takeIn(theirs.tab, other, renamed)).rejects.toEqual(refusal('damaged'));
    const flipped = Uint8Array.from(bytes, (byte, i) => (i === bytes.length - 20 ? byte ^ 1 : byte));
    for (const bad of [flipped, bytes.slice(0, -1), bytes.slice(0, start + 4)])
      await expect(takeIn(tab, root, bad)).rejects.toEqual(refusal('damaged'));
    for (const not of [new Uint8Array(), utf8ToBytes('a letter\nto somebody'), new Uint8Array(40)])
      await expect(takeIn(tab, root, not)).rejects.toEqual(refusal('not-ours'));
  });

  it('of a newer version is refused as newer, whichever part of it is', async () => {
    const root = newSecret();
    const { tab } = await opened(root);
    for (const more of [{ file: 2 }, { bundle: 2 }])
      await expect(takeIn(tab, root, await forged(root, [], more))).rejects.toEqual(refusal('newer'));
  });

  it('that stops half way leaves nothing of it', async () => {
    const root = newSecret();
    const stops: Kind = {
      ...coin,
      meet: () => {
        throw new Error('stopped here');
      }
    };
    const { browser, tab, id } = await opened(root, [{ kind: stops, sub: ['one'], value: 1 }], [stops]);
    const file = await forged(root, [
      { kind: 'names', v: 1, sub: [], value: NAMES },
      { kind: 'product/coin', v: 1, sub: ['one'], value: 2 }
    ]);
    /* RED WHEN: a tab closed half way has the names and never says that the rest did not come. */
    await expect(takeIn(tab, root, file)).rejects.toThrow('stopped here');
    expect(await valueIn(tab, id, WalletKinds.names)).toBeUndefined();
    browser.fill('for-good');
    const names = await forged(root, [{ kind: 'names', v: 1, sub: [], value: NAMES }]);
    await expect(takeIn(tab, root, names)).rejects.toMatchObject({ code: 'full' });
  });

  it('is not made of a locked wallet, whose sealed records nobody has opened', async () => {
    const root = newSecret();
    const { tab, id } = await opened(root);
    tab.closeRoot(id);
    await expect(recordsFileOf(tab, root)).rejects.toMatchObject({ code: 'unopenable' });
  });
});

describe('a bundle that goes by pairing', () => {
  it('lands with the wallet, its marks and a payment still on its way included', async () => {
    const root = newSecret();
    const now = Date.now();
    const send = (key: string, ttlAt: number) => ({
      kind: WalletKinds.sends,
      sub: [key],
      value: { key, ttlAt, outcome: null, understood: false },
      until: ttlAt
    });
    const old = await opened(root, [
      { kind: WalletKinds.names, value: NAMES },
      { kind: WalletKinds.words, value: { at: 7 } },
      { kind: WalletKinds.marks, sub: ['p'], value: mark(3) },
      { kind: coin, sub: ['one'], value: 'stays for a file' },
      send('open', now + 60_000),
      send('over', now - 60_000)
    ]);
    const { bytes } = await bundleOf(old.tab, old.id, 'pairing', { now });
    const { rows, leftOut } = await rowsIn(bytes, 'pairing', kinds.concat(Object.values(WalletKinds)));
    expect(leftOut).toBe(0);
    const typed = { kind: WalletKinds.names, value: { wallet: 'Typed here', accounts: {}, lastUsed: 0 } };
    const there = await opened(root, [typed, ...rows]);
    /* RED WHEN: what a person typed at the arrival gives way to a name that came. */
    expect(await valueIn(there.tab, there.id, WalletKinds.names)).toEqual({
      wallet: 'Typed here',
      accounts: { 1: 'Rent' },
      lastUsed: 0
    });
    expect(await valueIn(there.tab, there.id, WalletKinds.words)).toEqual({ at: 7 });
    expect(await valueIn(there.tab, there.id, WalletKinds.marks, ['p'])).toEqual(mark(3));
    /* RED WHEN: the same payment can be made again on the new device while its end is not known, its hour over or not. */
    expect(await valueIn(there.tab, there.id, WalletKinds.sends, ['open'])).toMatchObject({ key: 'open' });
    expect(await valueIn(there.tab, there.id, WalletKinds.sends, ['over'])).toMatchObject({ key: 'over' });
    expect(await valueIn(there.tab, there.id, coin, ['one'])).toBeUndefined();
  });

  it('says which kind it goes without, where there was no room for it', async () => {
    const old = await opened(newSecret(), [
      { kind: WalletKinds.names, value: NAMES },
      { kind: WalletKinds.profile, value: PROFILE }
    ]);
    const { bytes } = await bundleOf(old.tab, old.id, 'pairing', { without: WalletKinds.profile });
    /* RED WHEN: details that were too long to go are missing on the new device and nobody is told. */
    expect(await rowsIn(bytes, 'pairing', old.tab.kinds)).toMatchObject({
      without: 'profile',
      rows: [{ value: NAMES }]
    });
  });

  it('leaves out what this version does not know and what could not be read, and counts both', async () => {
    const root = newSecret();
    const later: Kind = { ...WalletKinds.words, version: 2 };
    const old = await opened(root, [{ kind: WalletKinds.names, value: NAMES }]);
    await old.browser.raw('midnight-wallet', 'records', 'readwrite', (s) =>
      s.put({ v: later.version, value: { at: 1 } }, [old.id, later.name, []])
    );
    const { bytes, unread } = await bundleOf(old.tab, old.id, 'pairing');
    expect(unread).toBe(1);
    expect(await rowsIn(bytes, 'pairing', old.tab.kinds)).toMatchObject({ leftOut: 1, rows: [{ value: NAMES }] });
    const plan = { kind: 'pieces', v: 1, sub: [], value: BAD_PLAN };
    const rows = [{ kind: 'later', v: 1, sub: [], value: 1 }, { kind: 'names' }, 7, plan];
    /* RED WHEN: a wallet cannot be brought to a device whose version is a week older. */
    expect(await rowsIn(await packed({ at: 1, unread: 2, rows }), 'pairing', old.tab.kinds)).toMatchObject({
      leftOut: 6,
      rows: []
    });
  });
});

it('leaves out of a file what cannot be read here, and says how much', async () => {
  const root = newSecret();
  const { tab } = await opened(root, [
    { kind: WalletKinds.names, value: NAMES },
    { kind: WalletKinds.pieces, value: BAD_PLAN }
  ]);
  const { bytes, unread } = await recordsFileOf(tab, root);
  /* RED WHEN: a plan that is damaged here is carried to where it meets a good one. */
  expect(unread).toBe(1);
  expect((await takeIn((await opened(root)).tab, root, bytes)).taken.map(({ kind }) => kind)).toEqual(['names']);
});

it('looks at what is here once for each kind, however many rows a file has', async () => {
  const root = newSecret();
  const { tab } = await opened(root);
  const rows = Array.from({ length: 40 }, (_, i) => ({ kind: 'product/coin', v: 1, sub: [`${i}`], value: i }));
  const file = await forged(root, rows);
  const looks = vi.spyOn(IDBObjectStore.prototype, 'getAll');
  const { taken } = await takeIn(tab, root, file);
  expect(taken).toHaveLength(40);
  /* RED WHEN: a file of some thousands of rows outlasts the limit of a write, and can never be opened. */
  expect(looks.mock.calls.length).toBeLessThan(rows.length);
  looks.mockRestore();
});

it('says what stays behind: how many of each, whether a file brings them, and the last day of what is over by itself', async () => {
  const now = Date.UTC(2026, 11, 27, 12);
  const until = (day: number): number => Date.UTC(2026, 11, day);
  const { tab, id } = await opened(newSecret(), [
    { kind: coin, sub: ['a'], value: 1 },
    { kind: coin, sub: ['b'], value: 1 },
    { kind: onItsWay, sub: ['over'], value: 1, until: until(28) },
    { kind: onItsWay, sub: ['a'], value: 1, until: until(29) },
    { kind: onItsWay, sub: ['b'], value: 1, until: until(30) },
    { kind: WalletKinds.terms, value: 1 }
  ]);
  /* RED WHEN: the old device is cleared while the only claim on a deposit is there and nobody was told. */
  expect(await staysBehind(tab, id, now)).toEqual([
    { kind: 'product/coin', count: 2, inAFile: true, until: null },
    { kind: 'product/on-its-way', count: 2, inAFile: false, until: until(29) }
  ]);
});

describe('a conversion', () => {
  const at = (sub: string, value: object): RowToKeep => ({ kind: WalletKinds.conversions, sub: [sub], value });
  const open = (nonce: string, landsBy: number | null = 5) => ({
    payment: `payment ${nonce}`,
    account: 0,
    request: { networkId: 'n', converter: 'c', kind: 'wrap', token: 't', amount: '6', to: 'us', nonce },
    txIds: landsBy === null ? [] : [`try of ${nonce}`],
    landsBy,
    ended: null
  });
  const over = (nonce: string, landsBy = 5) => ({ ...open(nonce, landsBy), ended: 'landed' });

  it('goes by either way while it may still land, and not before its first try or after its end', async () => {
    const { request: _, ...unread } = open('d');
    const records = [at('a', open('a')), at('b', open('b', null)), at('c', over('c')), at('d', unread)];
    const { tab, id } = await opened(newSecret(), records);
    for (const ride of ['pairing', 'file'] as const) {
      const { bytes, unread: left } = await bundleOf(tab, id, ride);
      /* RED WHEN: another browser is not told of a conversion that it could then make a second time. */
      expect((await rowsIn(bytes, ride, tab.kinds)).rows.map(({ value }) => value)).toEqual([open('a')]);
      /* RED WHEN: one that the wallet cannot read travels and stops its token there for good, or stays and nobody is told. */
      expect(left).toBe(1);
    }
  });

  it('that comes is taken unless another is on its way here, or the same one is over here', async () => {
    const root = newSecret();
    const places = ['none', 'open', 'over', 'same', 'untried', 'not-sent'];
    const from = await opened(
      root,
      places.map((sub) => at(sub, open('came')))
    );
    const { bytes } = await recordsFileOf(from.tab, root);
    const { tab, id } = await opened(root, [
      at('open', open('here')),
      at('over', over('here', 90)),
      at('same', over('came')),
      at('untried', open('here', null)),
      at('not-sent', { ...open('came', null), ended: 'not-sent' })
    ]);
    await takeIn(tab, root, bytes);
    const kept = (sub: string) => valueIn(tab, id, WalletKinds.conversions, [sub]);
    expect(await kept('none')).toEqual(open('came'));
    /* RED WHEN: a conversion that may still land here is forgotten for another. */
    expect(await kept('open')).toEqual(open('here'));
    /* RED WHEN: one tried earlier elsewhere, and still on its way, is dropped for one that is over here. */
    expect(await kept('over')).toEqual(open('came'));
    /* RED WHEN: a file opens again the payment that ended here, or that was never sent. */
    expect(await kept('same')).toEqual(over('came'));
    expect(await kept('not-sent')).toMatchObject({ ended: 'not-sent' });
    expect(await kept('untried')).toEqual(open('came'));
  });
});
