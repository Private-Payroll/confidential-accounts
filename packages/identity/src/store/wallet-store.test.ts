/** A record is changed on the row as it is, in one transaction, and memory follows only what is kept. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { newSecret } from '../keys/derivation.js';
import { type TestBrowser, testBrowser, testPasskey } from './browser-store.test-support.js';
import { type Kind, OF_THE_BROWSER, OF_THE_PAGE, WalletKinds, type WalletStore } from './index.js';

const DB = 'midnight-wallet';
const DAY = 86_400_000;
const { names, openLast, profile, sends, terms } = WalletKinds;
const leaves = { by: 'never', isMissed: false } as const;
const kept: Kind = { name: 'product/kept', version: 1, kept: 'sealed', drawn: false, atForget: 'stays', leaves };
const owned: Kind = {
  name: 'product/owned',
  version: 1,
  kept: 'sealed-by-its-owner',
  drawn: false,
  atForget: 'until-its-day',
  leaves
};
const kinds = [kept, owned];

let browser: TestBrowser;
beforeEach(() => {
  browser = testBrowser();
});
afterEach(() => {
  browser.close();
});

const aWallet = async (tab: WalletStore) => {
  const root = newSecret();
  const seen = tab.wallets().map((w) => w.id);
  return { root, id: await tab.landWallet({ root, arrived: 'made', passkeys: [testPasskey('first')], seen }) };
};
const name = { kind: names, sub: ['wallet'] };
const rename = (tab: WalletStore, id: string, value: string) =>
  tab.of(id).change([name], () => ({ put: [{ ...name, value }], answer: undefined }));
const nameIn = (tab: WalletStore, id: string) =>
  tab
    .of(id)
    .drawn(names)
    ?.map((row) => (row.whole ? row.value : row.why.code));

describe('a change', () => {
  it('decides on the row as it is, so neither of two tabs undoes the other', async () => {
    const [one, two] = [browser.tab(), browser.tab()];
    const { id, root } = await aWallet(one);
    await two.openRoot(id);
    expect(root.length).toBe(32);
    const row = { kind: profile };
    const add = (tab: WalletStore, word: string) =>
      tab.of(id).change([row], ([rows]) => {
        const there = rows?.[0];
        const words = there?.whole === true && Array.isArray(there.value) ? there.value : [];
        return { put: [{ ...row, value: [...words, word] }], answer: words.length };
      });
    const before = await Promise.all([add(one, 'a'), add(two, 'b'), add(one, 'c')]);
    expect(before.sort()).toEqual([0, 1, 2]);
    const [[found] = []] = await two.of(id).read([row]);
    expect(found).toMatchObject({ whole: true, value: expect.arrayContaining(['a', 'b', 'c']) });
  });

  it('writes nothing when what decides refuses, and gives its refusal back as it was', async () => {
    const tab = browser.tab();
    const { id } = await aWallet(tab);
    const refusal = new Error('already on its way');
    await expect(
      tab.of(id).change([name], () => {
        throw refusal;
      })
    ).rejects.toBe(refusal);
    expect(nameIn(tab, id)).toEqual([]);
  });

  it('writes only a row it read', async () => {
    const tab = browser.tab();
    const { id } = await aWallet(tab);
    const other = { kind: names, sub: ['other'], value: 'x' };
    await expect(tab.of(id).change([name], () => ({ put: [other], answer: 0 }))).rejects.toThrow(TypeError);
    await expect(tab.of(id).change([name], () => ({ drop: [{ kind: names, under: [] }], answer: 0 }))).rejects.toThrow(
      TypeError
    );
    expect(await tab.of(id).change([{ kind: names, under: [] }], () => ({ put: [other], answer: 1 }))).toBe(1);
  });

  it('reads the older rows of a kind that has moved on, and leaves every other kind as it was', async () => {
    const later: Kind = { ...kept, version: 2 };
    const [older, newer] = [browser.tab({ kinds }), browser.tab({ kinds: [later, owned] })];
    const { id, root } = await aWallet(older);
    await newer.openRoot(id);
    expect(root.length).toBe(32);
    const at = (kind: Kind, sub: string) => ({ kind, sub: [sub] });
    const put = (tab: WalletStore, row: ReturnType<typeof at>, value: unknown) =>
      tab.of(id).change([row], () => ({ put: [{ ...row, value }], answer: undefined }));
    const read = async (tab: WalletStore, row: ReturnType<typeof at>) => (await tab.of(id).read([row]))[0]?.[0];
    await put(older, at(kept, 'a'), { was: 1 });
    await rename(older, id, 'mine');
    /* RED WHEN: a kind's new version makes its own older rows, or another kind's rows, read as damaged. */
    expect(await read(newer, at(later, 'a'))).toMatchObject({ whole: true, value: { was: 1 } });
    expect(await newer.of(id).read([name])).toMatchObject([[{ whole: true, value: 'mine' }]]);
    await put(newer, at(later, 'b'), { was: 2 });
    await rename(newer, id, 'still mine');
    expect(await read(older, at(kept, 'b'))).toMatchObject({ whole: false, why: { code: 'newer' } });
    expect(await older.of(id).read([name])).toMatchObject([[{ whole: true, value: 'still mine' }]]);
    await expect(older.forgetWallet(id)).rejects.toMatchObject({ code: 'newer' });
    await newer.forgetWallet(id);
  });

  it('opens a sealed row only as the version it was sealed as', async () => {
    const later: Kind = { ...kept, version: 2 };
    const tab = browser.tab({ kinds: [later, owned] });
    const { id } = await aWallet(tab);
    const row = { kind: later, sub: ['a'] };
    await tab.of(id).change([row], () => ({ put: [{ ...row, value: 'x' }], answer: undefined }));
    const [key] = (await browser.raw(DB, 'records', 'readonly', (s) => s.getAllKeys())).filter(
      (k) => Array.isArray(k) && k[1] === later.name
    );
    const there = await browser.raw<object>(DB, 'records', 'readonly', (s) => s.get(key ?? ''));
    /* RED WHEN: the version a row says it has can be changed without breaking its seal, or is not read at all. */
    for (const [v, code] of [
      [1, 'unopenable'],
      [0, 'damaged'],
      ['2', 'damaged']
    ]) {
      await browser.raw(DB, 'records', 'readwrite', (s) => s.put({ ...there, v }, key));
      expect(await tab.of(id).read([row])).toMatchObject([[{ whole: false, why: { code } }]]);
    }
  });

  it('is refused whole by one row of a newer version', async () => {
    const tab = browser.tab();
    const { id } = await aWallet(tab);
    await browser.raw(DB, 'records', 'readwrite', (s) => s.put({ v: 2, value: 'later' }, [id, 'names', ['wallet']]));
    await expect(rename(tab, id, 'mine')).rejects.toMatchObject({ code: 'newer' });
    const [[found] = []] = await tab.of(id).read([name]);
    expect(found).toMatchObject({ whole: false, why: { code: 'newer' } });
    expect(await browser.raw(DB, 'records', 'readonly', (s) => s.get([id, 'names', ['wallet']]))).toMatchObject({
      v: 2
    });
  });

  it('is refused for a wallet that is not here, and leaves no row of it', async () => {
    const tab = browser.tab();
    await expect(rename(tab, 'nobody', 'x')).rejects.toMatchObject({ code: 'gone' });
    await expect(tab.of('nobody').read([name])).rejects.toMatchObject({ code: 'gone' });
    expect(await browser.raw(DB, 'records', 'readonly', (s) => s.count())).toBe(0);
  });

  it('refuses a kind that was not declared, and a sealed one while its wallet is closed', async () => {
    const tab = browser.tab();
    const { id } = await aWallet(tab);
    await expect(tab.of(id).read([{ kind: kept }])).rejects.toThrow(TypeError);
    tab.closeRoot(id);
    await expect(tab.of(id).read([{ kind: profile }])).rejects.toMatchObject({ code: 'unopenable' });
    /* RED WHEN: a locked wallet's payments on their way read as none. */
    expect(tab.of(id).drawn(sends)).toBeNull();
  });

  it('is closed by the closer of its own opening alone', async () => {
    const tab = browser.tab();
    const { id } = await aWallet(tab);
    const first = tab.closerOf(id);
    await tab.openRoot(id);
    first();
    /* RED WHEN: the late end of one opening closes the next, under a person who has just unlocked. */
    expect(tab.of(id).drawn(sends)).not.toBeNull();
    tab.closerOf(id)();
    expect(tab.of(id).drawn(sends)).toBeNull();
    expect(tab.closerOf('nobody')).not.toThrow();
  });
});

describe('a sealed row', () => {
  it('names nothing in the clear but its wallet, its kind and its last day', async () => {
    const tab = browser.tab();
    const { id } = await aWallet(tab);
    const send = { kind: sends, sub: ['tx-1'] };
    const until = Date.now();
    await tab.of(id).change([send], () => ({ put: [{ ...send, value: { to: 'mn_addr' }, until }], answer: 0 }));
    const rows = await browser.raw(DB, 'records', 'readonly', (s) => s.getAllKeys());
    const row = await browser.raw<{ until: number }>(DB, 'records', 'readonly', (s) =>
      s.get(rows.find((k) => Array.isArray(k) && k[1] === 'sends') ?? '')
    );
    expect(row.until % DAY).toBe(0);
    expect(row.until).toBeGreaterThanOrEqual(until);
    const seen = JSON.stringify([rows, row], (_k, v: unknown) =>
      v instanceof Uint8Array ? new TextDecoder().decode(v) : v
    );
    expect(seen).not.toMatch(/tx-1|mn_addr/u);
  });

  it('opens nowhere but in its own place', async () => {
    const tab = browser.tab({ kinds });
    const { id } = await aWallet(tab);
    const [a, b] = [
      { kind: kept, sub: ['a'] },
      { kind: kept, sub: ['b'] }
    ];
    await tab.of(id).change([a, b], () => ({
      put: [
        { ...a, value: 1 },
        { ...b, value: 2 }
      ],
      answer: 0
    }));
    const keys = (await browser.raw(DB, 'records', 'readonly', (s) => s.getAllKeys())).filter(
      (k) => Array.isArray(k) && k[1] === kept.name
    );
    const moved: unknown = await browser.raw(DB, 'records', 'readonly', (s) => s.get(keys[0] ?? ''));
    await browser.raw(DB, 'records', 'readwrite', (s) => s.put(moved, keys[1]));
    const [found = []] = await tab.of(id).read([{ kind: kept, under: [] }]);
    /* RED WHEN: a row copied over another of its kind is read as that other. */
    expect(found.map((row) => (row.whole ? 'whole' : row.why.code)).sort()).toEqual(['unopenable', 'whole']);
  });

  it('is found with all that begin alike, and dropped with them', async () => {
    const tab = browser.tab({ kinds });
    const { id } = await aWallet(tab);
    const all: { kind: Kind; under: string[] } = { kind: kept, under: [] };
    const put = [
      ['v1', 's1'],
      ['v1', 's2'],
      ['v2', 's1']
    ].map((sub) => ({ kind: kept, sub, value: sub.join() }));
    await tab.of(id).change([all], () => ({ put, answer: 0 }));
    const ofOne = { kind: kept, under: ['v1'] };
    const read = async (named: typeof all) =>
      (await tab.of(id).read([named]))[0]?.map((row) => (row.whole ? row.value : null)).sort();
    expect(await read(ofOne)).toEqual(['v1,s1', 'v1,s2']);
    await tab.of(id).change([ofOne], () => ({ drop: [ofOne], answer: 0 }));
    expect(await read(all)).toEqual(['v2,s1']);
  });

  it('that its owner sealed is kept as it was given, for a page with no wallet too', async () => {
    const tab = browser.tab({ kinds });
    const row = { kind: owned, sub: ['slot'], value: { sealed: 'theirs' }, until: Date.now() + DAY };
    await tab.of(OF_THE_PAGE).change([row], () => ({ put: [row], answer: 0 }));
    expect(await tab.of(OF_THE_PAGE).read([row])).toMatchObject([[{ value: { sealed: 'theirs' } }]]);
    const { until: _until, ...endless } = row;
    await expect(tab.of(OF_THE_PAGE).change([row], () => ({ put: [endless], answer: 0 }))).rejects.toThrow(TypeError);
  });

  it('that stays after a forget is never given a day to go', async () => {
    const stays: Kind = { ...owned, name: 'product/stays', atForget: 'stays' };
    const tab = browser.tab({ kinds: [...kinds, stays] });
    const row = { kind: stays, sub: ['slot'], value: {}, until: Date.now() + DAY };
    // RED WHEN: such a row is written, and the next opening after a forget clears what the wallet needs when it is back.
    await expect(tab.of(OF_THE_PAGE).change([row], () => ({ put: [row], answer: 0 }))).rejects.toThrow(TypeError);
  });
});

describe('memory', () => {
  it('changes once the write is complete, and in every tab', async () => {
    const [one, two] = [browser.tab(), browser.tab()];
    const { id } = await aWallet(one);
    await two.ready();
    const heard = vi.fn();
    const stop = two.subscribe(heard);
    const drawn = one.of(id).drawn(names);
    expect(one.of(id).drawn(names)).toBe(drawn);
    const saving = rename(one, id, 'Mine');
    expect(nameIn(one, id)).toEqual([]);
    await saving;
    expect(nameIn(one, id)).toEqual(['Mine']);
    await vi.waitFor(() => {
      expect(nameIn(two, id)).toEqual(['Mine']);
    });
    expect(heard).toHaveBeenCalled();
    stop();
  });

  it('is said to be open only once all that screens draw is read', async () => {
    const other = browser.tab();
    const { id } = await aWallet(other);
    await rename(other, id, 'Mine');
    const letGo = await browser.stopATab(DB, ['wallets', 'records']);
    const tab = browser.tab();
    const states: unknown[] = [];
    tab.subscribe(() => states.push([tab.standing().state, nameIn(tab, id)]));
    /* RED WHEN: a change heard from another tab while this one opens passes for the opening. */
    const channel = new BroadcastChannel(DB);
    channel.postMessage({ touched: [] });
    await new Promise((resolve) => setTimeout(resolve, 100));
    letGo();
    await tab.ready();
    channel.close();
    expect(states.filter((s) => Array.isArray(s) && s[0] === 'open')).not.toContainEqual(['open', undefined]);
    expect(states).toContainEqual(['open', ['Mine']]);
  });

  it('is left as it was by a write that is refused', async () => {
    const tab = browser.tab();
    const { id } = await aWallet(tab);
    await rename(tab, id, 'Mine');
    browser.fill('for-good');
    await expect(rename(tab, id, 'Other')).rejects.toMatchObject({ code: 'full' });
    expect(nameIn(tab, id)).toEqual(['Mine']);
    /* RED WHEN: opening a wallet writes, so a full browser locks a person out. */
    expect((await browser.tab().openRoot(id)).length).toBe(32);
  });
});

describe('forgetting a wallet', () => {
  it('drops the root in every tab, and keeps sealed only what money still hangs on', async () => {
    const [one, two] = [browser.tab({ kinds }), browser.tab({ kinds })];
    const { id, root } = await aWallet(one);
    await two.openRoot(id);
    const rows = [
      { ...name, value: 'Mine' },
      { kind: sends, sub: ['open'], value: 1, until: Date.now() + DAY },
      { kind: sends, sub: ['over'], value: 2, until: Date.now() - 2 * DAY },
      { kind: kept, sub: ['secret'], value: 3 }
    ];
    await one.of(id).change(rows, () => ({ put: rows, answer: 0 }));
    await one.forgetWallet(id);
    expect(one.wallets()).toEqual([]);
    expect(one.of(OF_THE_BROWSER).drawn(openLast)).toBeDefined();
    await vi.waitFor(() => {
      expect(two.standing()).toMatchObject({ forgotten: [id], gone: [] });
    });
    expect(two.wallets()).toEqual([]);
    expect(two.of(id).drawn(sends)).toBeNull();
    const left = await browser.raw(DB, 'records', 'readonly', (s) => s.getAllKeys());
    expect(left.map((key) => (Array.isArray(key) ? key[1] : key))).toEqual([kept.name, 'sends']);

    await one.landWallet({ root, arrived: 'recovered', passkeys: [testPasskey('again')], seen: [] });
    expect(await one.of(id).read([{ kind: kept, sub: ['secret'] }])).toMatchObject([[{ value: 3 }]]);
    expect(one.of(id).drawn(sends)).toMatchObject([{ value: 1 }]);
  });

  it('drops the root of a tab that was still opening it', async () => {
    const [one, two] = [browser.tab({ kinds }), browser.tab({ kinds })];
    const { id } = await aWallet(one);
    const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
    let goOn: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      goOn = resolve;
    });
    const asked = vi.spyOn(crypto.subtle, 'decrypt').mockImplementation(async (...args) => {
      await held;
      return decrypt(...args);
    });
    const opening = two.openRoot(id);
    await vi.waitFor(() => {
      expect(asked).toHaveBeenCalled();
    });
    await one.forgetWallet(id);
    await vi.waitFor(() => {
      expect(two.standing().forgotten).toEqual([id]);
    });
    goOn();
    await expect(opening).rejects.toMatchObject({ code: 'gone' });
    /* RED WHEN: the tab holds the root of a forgotten wallet, and offers to keep it here again. */
    await expect(two.of(id).read([name])).rejects.toMatchObject({ code: 'gone' });
    expect(two.standing().gone).toEqual([]);
    asked.mockRestore();
  });

  it('that is heard after the wallet came back hides nothing', async () => {
    const tab = browser.tab();
    const { id } = await aWallet(tab);
    const late = new BroadcastChannel(DB);
    late.postMessage({ forgot: id });
    const heard: (readonly string[])[] = [];
    tab.subscribe(() => heard.push(tab.standing().forgotten));
    await vi.waitFor(() => {
      expect(heard).toContainEqual([id]);
    });
    late.close();
    /* RED WHEN: a wallet that is here is told as forgotten until the page is loaded again. */
    await vi.waitFor(() => {
      expect(tab.standing().forgotten).toEqual([]);
    });
    expect(tab.wallets()).toMatchObject([{ id }]);
    expect((await tab.openRoot(id)).length).toBe(32);
  });

  it('is refused while a kind this version does not know has a row, and removes nothing', async () => {
    const tab = browser.tab({ kinds });
    const { id } = await aWallet(tab);
    await tab.of(id).change([{ kind: kept }], () => ({ put: [{ kind: kept, value: 1 }], answer: 0 }));
    await expect(browser.tab().forgetWallet(id)).rejects.toMatchObject({ code: 'newer' });
    expect(await browser.raw(DB, 'wallets', 'readonly', (s) => s.count())).toBe(1);
  });

  it('is followed, at a later opening, by the end of the rows whose day has passed; a wallet that is here keeps its own', async () => {
    const tab = browser.tab();
    const { id } = await aWallet(tab);
    const past = { v: 1, value: 0, until: Date.now() - DAY };
    await browser.raw(DB, 'records', 'readwrite', (s) => s.put(past, [id, 'sends', ['held']]));
    await browser.raw(DB, 'records', 'readwrite', (s) => s.put(past, ['away', 'sends', ['ended']]));
    await browser.raw(DB, 'records', 'readwrite', (s) =>
      s.put({ ...past, until: Date.now() + DAY }, ['away', 'sends', ['open']])
    );
    await browser.tab().ready();
    await vi.waitFor(async () => {
      const keys = await browser.raw(DB, 'records', 'readonly', (s) => s.getAllKeys());
      expect(keys).not.toContainEqual(['away', 'sends', ['ended']]);
      expect(keys).toContainEqual(['away', 'sends', ['open']]);
      expect(keys).toContainEqual([id, 'sends', ['held']]);
    });
  });
});

it('keeps a row of the browser that belongs to no wallet, before any is here', async () => {
  const tab = browser.tab();
  const row = { kind: terms, sub: ['preprod'], value: 1 };
  await tab.of(OF_THE_BROWSER).change([row], () => ({ put: [row], answer: 0 }));
  expect(tab.of(OF_THE_BROWSER).drawn(terms)).toMatchObject([{ value: 1 }]);
});
