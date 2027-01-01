/** What a person is told when the browser is full, held up, updated, refused or cleared, and what is still kept then. */
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { newSecret } from '../keys/derivation.js';
import { type TestBrowser, testBrowser, testPasskey } from './browser-store.test-support.js';
import { type Standing, WalletKinds, type WalletStore } from './index.js';

const DB = 'midnight-wallet';
const CACHE = 'midnight-wallet-cache';
const { marks, names, sends } = WalletKinds;
const name = { kind: names, sub: ['wallet'] };
let browser: TestBrowser;
beforeEach(() => {
  browser = testBrowser();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  browser.close();
  vi.restoreAllMocks();
});

const rename = (tab: WalletStore, id: string, value: string) =>
  tab.of(id).change([name], () => ({ put: [{ ...name, value }], answer: value }));
const until = (tab: WalletStore, is: (s: Standing) => boolean) =>
  vi.waitFor(() => {
    expect(is(tab.standing())).toBe(true);
  });

describe('a full browser', () => {
  it('gives up its caches, keeps every record, and writes', async () => {
    const tab = browser.tab({ cacheStores: ['made-again'] });
    const id = await tab.landWallet({ root: newSecret(), arrived: 'made', passkeys: [testPasskey('first')], seen: [] });
    await rename(tab, id, 'Before');
    await tab.of(id).cache.step<void>(['made-again'], 'readwrite', ({ rows, done }) => {
      rows('made-again').put(1, 'x');
      done();
    });
    browser.fill('emptied');
    expect(await rename(tab, id, 'After')).toBe('After');
    expect(await browser.raw(CACHE, 'made-again', 'readonly', (s) => s.count())).toBe(0);
    expect(await browser.raw(DB, 'wallets', 'readonly', (s) => s.count())).toBe(1);
  });

  it('gives up the files it can download again, however large, before it refuses a record', async () => {
    const tab = browser.tab({ cacheStores: ['made-again'] });
    const id = await tab.landWallet({ root: newSecret(), arrived: 'made', passkeys: [testPasskey('first')], seen: [] });
    await tab.of(id).cache.step<void>(['made-again'], 'readwrite', ({ rows, done }) => {
      rows('made-again').put(1, 'x');
      done();
    });
    const kept = new Set(['proving-keys/vault/a', 'proving-keys/account/b']);
    vi.stubGlobal('caches', { keys: async () => [...kept], delete: async (one: string) => kept.delete(one) });
    browser.fill('emptied');
    /* RED WHEN: hundreds of megabytes of public files stand while a payment's record finds no room. */
    expect(await rename(tab, id, 'After')).toBe('After');
    expect([...kept]).toEqual([]);
    vi.unstubAllGlobals();
  });

  it.each(['keys', 'delete'] as const)(
    'writes a record though the downloaded files never answer: %s',
    async (what) => {
      const tab = browser.tab({ cacheStores: ['made-again'] });
      const id = await tab.landWallet({
        root: newSecret(),
        arrived: 'made',
        passkeys: [testPasskey('first')],
        seen: []
      });
      await tab.of(id).cache.step<void>(['made-again'], 'readwrite', ({ rows, done }) => {
        rows('made-again').put(1, 'x');
        done();
      });
      const never = () => new Promise(() => undefined);
      vi.stubGlobal('caches', { keys: async () => ['proving-keys/vault/a'], delete: async () => true, [what]: never });
      browser.fill('emptied');
      /* RED WHEN: a payment's record waits for ever on public files being let go. */
      expect(await rename(tab, id, 'After')).toBe('After');
      vi.unstubAllGlobals();
    },
    15_000
  );

  it('keeps every cache where what was to be written can be done without', async () => {
    const tab = browser.tab({ cacheStores: ['made-again'] });
    const id = await tab.landWallet({ root: newSecret(), arrived: 'made', passkeys: [testPasskey('first')], seen: [] });
    await tab.of(id).cache.step<void>(['made-again'], 'readwrite', ({ rows, done }) => {
      rows('made-again').put(1, 'x');
      done();
    });
    browser.fill('emptied');
    const row = { ...name, value: 'Mine' };
    const change = tab.of(id).change([name], () => ({ put: [row], answer: 0 }), { onlyIfThereIsRoom: true });
    await expect(change).rejects.toMatchObject({ code: 'full' });
    /* RED WHEN: a counter nobody waits for costs every wallet its saved balance. */
    expect(await browser.raw(CACHE, 'made-again', 'readonly', (s) => s.count())).toBe(1);
  });

  it('still tries again where the browser will not list its databases', async () => {
    const tab = browser.tab();
    const id = await tab.landWallet({ root: newSecret(), arrived: 'made', passkeys: [testPasskey('first')], seen: [] });
    await tab.of(id).cache.step<void>(['checkpoints'], 'readwrite', ({ rows, done }) => {
      rows('checkpoints').put(1, 'x');
      done();
    });
    browser.factory.databases = () => Promise.reject(new DOMException('', 'SecurityError'));
    browser.fill('emptied');
    expect(await rename(tab, id, 'After')).toBe('After');
  });

  it('that stays full keeps nothing of a landing, and says so', async () => {
    const tab = browser.tab();
    await tab.ready();
    browser.fill('for-good');
    const root = newSecret();
    await expect(
      tab.landWallet({ root, arrived: 'made', passkeys: [testPasskey('first')], seen: [] })
    ).rejects.toMatchObject({
      code: 'full'
    });
    expect(tab.wallets()).toEqual([]);
    expect(await browser.raw(DB, 'wallets', 'readonly', (s) => s.count())).toBe(0);
  });
});

describe('a tab stopped inside a write', () => {
  it('is said after five seconds, and what was refused is never written later', async () => {
    const tab = browser.tab();
    const id = await tab.landWallet({ root: newSecret(), arrived: 'made', passkeys: [testPasskey('first')], seen: [] });
    const letGo = await browser.stopATab(DB, ['wallets', 'records']);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const refused = expect(rename(tab, id, 'Late')).rejects.toMatchObject({ code: 'held-up' });
    await vi.advanceTimersByTimeAsync(5000);
    await refused;
    vi.useRealTimers();
    letGo();
    /* RED WHEN: the person is told nothing was saved and the transaction is left waiting. */
    expect(await browser.raw(DB, 'records', 'readonly', (s) => s.get([id, 'names', ['wallet']]))).toBeUndefined();
    expect(await rename(tab, id, 'Next')).toBe('Next');
  });

  it('or an opening that is held is said too, and used when it comes', async () => {
    const waiting: (() => void)[] = [];
    const { factory } = browser;
    const open = factory.open.bind(factory);
    let opened = 0;
    factory.open = (database, version) => {
      const request = open(database, version);
      if (database !== DB) return request;
      opened += 1;
      return new Proxy(request, {
        get: (target, key) => {
          const value: unknown = Reflect.get(target, key, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
        set: (target, key, handler: unknown) => {
          if (key !== 'onsuccess' || typeof handler !== 'function') return Reflect.set(target, key, handler, target);
          target.addEventListener('success', () => waiting.push(() => void handler()));
          return true;
        }
      });
    };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const tab = browser.tab();
    const refused = expect(tab.ready()).rejects.toMatchObject({ code: 'held-up' });
    await vi.advanceTimersByTimeAsync(5000);
    await refused;
    vi.useRealTimers();
    expect(tab.standing()).toMatchObject({ state: 'closed', error: { code: 'held-up' } });
    await vi.waitFor(() => {
      expect(waiting).toHaveLength(1);
    });
    waiting[0]?.();
    await until(tab, (s) => s.state === 'open' && s.error === null);
    expect(opened).toBe(1);
  });
});

describe('a store that cannot be opened', () => {
  it('says to update when a newer version of the database is here', async () => {
    const asked = browser.factory.open(DB, 9);
    await new Promise<void>((resolve) => {
      asked.onsuccess = () => {
        asked.result.close();
        resolve();
      };
    });
    const tab = browser.tab();
    await expect(tab.ready()).rejects.toMatchObject({ code: 'newer' });
    expect(tab.standing()).toMatchObject({ state: 'closed', error: { code: 'newer' } });
  });

  it('says to reload when a newer version opens beside it, and does not open again', async () => {
    const tab = browser.tab();
    const id = await tab.landWallet({ root: newSecret(), arrived: 'made', passkeys: [testPasskey('first')], seen: [] });
    const asked = browser.factory.open(DB, 2);
    await new Promise<void>((resolve) => {
      asked.onsuccess = () => {
        asked.result.close();
        resolve();
      };
    });
    expect(tab.standing()).toMatchObject({ state: 'closed', error: { code: 'newer' }, gone: [] });
    await expect(rename(tab, id, 'x')).rejects.toMatchObject({ code: 'newer' });
  });

  it('says the browser refused, and tries again when asked', async () => {
    let refuses = true;
    const tab = browser.tab({
      factory: () => {
        if (refuses) throw new DOMException('', 'SecurityError');
        return browser.factory;
      }
    });
    await expect(tab.ready()).rejects.toMatchObject({ code: 'refused' });
    refuses = false;
    await tab.ready();
    expect(tab.standing()).toMatchObject({ state: 'open', error: null });
  });
});

describe('data cleared under an open wallet', () => {
  const opened = async () => {
    const tab = browser.tab();
    const root = newSecret();
    const passkeys = [testPasskey('mine', { signCount: 3 })];
    const id = await tab.landWallet({ root, arrived: 'made', passkeys, seen: [] });
    const rows = [
      { ...name, value: 'Mine' },
      { kind: sends, sub: ['tx'], value: 'on its way', until: Date.now() + 1 },
      { kind: marks, sub: ['me'], value: { counter: 4, digest: 'd' } }
    ];
    await tab.of(id).change(rows, () => ({ put: rows, answer: 0 }));
    return { tab, root, id };
  };
  const stillThere = (tab: WalletStore, id: string) => {
    expect(tab.of(id).drawn(sends)).toMatchObject([{ value: 'on its way' }]);
    expect(tab.of(id).drawn(marks)).toMatchObject([{ value: { counter: 4 } }]);
    expect(tab.of(id).drawn(names)).toMatchObject([{ value: 'Mine' }]);
    expect(tab.passkeysOf(id)).toMatchObject([{ credentialId: 'mine', signCount: 3 }]);
    expect(tab.standing()).toMatchObject({ gone: [id], forgotten: [] });
  };

  it('is said at once, and no empty store is opened in its place', async () => {
    const { tab, id } = await opened();
    await browser.clearSiteData();
    await until(tab, (s) => s.gone.includes(id));
    await expect(tab.of(id).read([name])).rejects.toMatchObject({ code: 'gone' });
    stillThere(tab, id);
    expect(await browser.factory.databases()).toEqual([]);
  });

  it.each(['the database deleted', 'the row gone, seen by a read', 'the row gone, seen by a message'])(
    'keeps what this tab holds, and puts it all back: %s',
    async (how) => {
      const { tab, root, id } = await opened();
      if (how === 'the database deleted') browser.factory.deleteDatabase(DB);
      else {
        await browser.raw(DB, 'wallets', 'readwrite', (s) => s.clear());
        await browser.raw(DB, 'records', 'readwrite', (s) => s.clear());
        if (how.endsWith('a read')) await expect(tab.of(id).read([name])).rejects.toMatchObject({ code: 'gone' });
        else {
          const other = new BroadcastChannel(DB);
          other.postMessage({ touched: [names, sends, marks].map((kind) => [id, kind.name]) });
          other.close();
        }
      }
      await until(tab, (s) => s.gone.includes(id));
      stillThere(tab, id);

      /* RED WHEN: a wallet kept here again no longer knows of the payment it sent. */
      await tab.landWallet({ root, arrived: 'made', seen: [] });
      const later = browser.tab();
      expect(Buffer.from(await later.openRoot(id)).equals(root)).toBe(true);
      expect(later.of(id).drawn(sends)).toMatchObject([{ value: 'on its way' }]);
      expect(later.of(id).drawn(marks)).toMatchObject([{ value: { counter: 4 } }]);
      expect(later.passkeysOf(id)).toMatchObject([{ credentialId: 'mine', signCount: 3 }]);
      expect(tab.standing()).toMatchObject({ gone: [] });
    }
  );

  it.each(['the site data', 'the rows'])('lets go of a wallet its person had already left: %s', async (what) => {
    const { tab, id } = await opened();
    const close = tab.closerOf(id);
    if (what === 'the site data') await browser.clearSiteData();
    else {
      for (const rows of ['wallets', 'records']) await browser.raw(DB, rows, 'readwrite', (s) => s.clear());
      await expect(tab.of(id).read([name])).rejects.toMatchObject({ code: 'gone' });
    }
    await until(tab, (s) => s.gone.includes(id));
    /* RED WHEN: a wallet locked just before its data went stays open here, with its key, until the page is loaded again. */
    close();
    expect(tab.of(id).drawn(sends)).toBeNull();
    await until(tab, (s) => s.gone.length === 0 && s.state === 'open');
    expect(tab.wallets()).toEqual([]);
  });

  it('is not brought back by a press that a forget in another tab overtook', async () => {
    const { tab, root, id } = await opened();
    for (const rows of ['wallets', 'records']) await browser.raw(DB, rows, 'readwrite', (s) => s.clear());
    await expect(tab.of(id).read([name])).rejects.toMatchObject({ code: 'gone' });
    const two = browser.tab();
    await two.ready();
    const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, 'encrypt').mockImplementationOnce(async (...args) => {
      const sealed = await encrypt(...args);
      await two.forgetWallet(id);
      await until(tab, (s) => s.forgotten.includes(id));
      return sealed;
    });
    /* RED WHEN: a wallet that was forgotten comes back with no passkey, for anybody at the keyboard to give one. */
    await expect(tab.landWallet({ root, arrived: 'made', seen: [] })).rejects.toMatchObject({ code: 'gone' });
    expect(two.wallets()).toEqual([]);
  });

  it('is not brought back by a press just after a forget was heard', async () => {
    const { tab, root, id } = await opened();
    await browser.tab().forgetWallet(id);
    await until(tab, (s) => s.forgotten.includes(id));
    /* RED WHEN: only a forget heard during the landing is looked for, and the wallet is back with no passkey. */
    await expect(tab.landWallet({ root, arrived: 'made', seen: [] })).rejects.toMatchObject({ code: 'gone' });
    expect(tab.wallets()).toEqual([]);
  });

  it('is kept here again from each of two tabs, and its passkey is there each time', async () => {
    const { tab, root, id } = await opened();
    const two = browser.tab();
    await two.openRoot(id);
    await browser.clearSiteData();
    for (const each of [tab, two]) await until(each, (s) => s.gone.includes(id));
    /* RED WHEN: the second tab to keep the wallet writes it with no passkey, and nobody can open it. */
    for (const each of [tab, two]) {
      await each.landWallet({ root, arrived: 'made', seen: [] });
      expect(each.passkeysOf(id)).toMatchObject([{ credentialId: 'mine', signCount: 3 }]);
      const later = browser.tab();
      await later.ready();
      expect(later.passkeysOf(id)).toMatchObject([{ credentialId: 'mine', signCount: 3 }]);
    }
  });

  it.each(['the data cleared', 'the rows gone'])(
    'puts back what this tab alone holds, also when another tab kept the wallet first: %s',
    async (how) => {
      const { tab, root, id } = await opened();
      const two = browser.tab();
      await two.openRoot(id);
      const only = { kind: sends, sub: ['only here'], value: 'known to one tab', until: Date.now() + 1 };
      const lower = { kind: marks, sub: ['me'], value: { counter: 2, digest: 'old' } };
      const values = (of: WalletStore) =>
        of
          .of(id)
          .drawn(sends)
          ?.map((row) => (row.whole ? row.value : null)) ?? [];
      /* The one tab writes, and the data goes before the other has read it: here, the rows go unheard. */
      const before = await browser.raw(DB, 'records', 'readonly', (s) => s.getAllKeys());
      await tab.of(id).change([only], () => ({ put: [only], answer: 0 }));
      await vi.waitFor(() => {
        expect(values(two)).toContain('known to one tab');
      });
      const added = (await browser.raw(DB, 'records', 'readonly', (s) => s.getAllKeys())).filter(
        (key) => !before.some((k) => JSON.stringify(k) === JSON.stringify(key))
      );
      for (const key of added) await browser.raw(DB, 'records', 'readwrite', (s) => s.delete(key));
      await two.of(id).read([{ kind: sends, under: [] }]);
      two.closeRoot(id);
      await two.openRoot(id);
      expect(values(two)).not.toContain('known to one tab');
      if (how === 'the data cleared') await browser.clearSiteData();
      else {
        await browser.raw(DB, 'wallets', 'readwrite', (s) => s.clear());
        await browser.raw(DB, 'records', 'readwrite', (s) => s.clear());
        for (const each of [tab, two]) await expect(each.of(id).read([name])).rejects.toMatchObject({ code: 'gone' });
      }
      for (const each of [tab, two]) await until(each, (s) => s.gone.includes(id));

      await two.landWallet({ root, arrived: 'made', seen: [] });
      if (how === 'the data cleared') {
        await tab.landWallet({ root, arrived: 'made', records: [lower], seen: [] });
        expect(values(tab)).toContain('known to one tab');
      }
      /* RED WHEN: the payment one tab knew of is known nowhere, and the same payment is not refused. */
      await vi.waitFor(() => {
        for (const each of [tab, two]) expect([...values(each)].sort()).toEqual(['known to one tab', 'on its way']);
      });
      expect(two.of(id).drawn(marks)).toMatchObject([{ value: { counter: 4 } }]);
    }
  );

  it('is not said where the browser only closed the connection, and the wallet goes on', async () => {
    const { tab, id } = await opened();
    const said = vi.fn<(gone: readonly string[]) => void>();
    tab.subscribe(() => {
      said(tab.standing().gone);
    });
    browser.closeConnections();
    expect(await rename(tab, id, 'After')).toBe('After');
    expect(tab.of(id).drawn(names)).toMatchObject([{ value: 'After' }]);
    expect(tab.passkeysOf(id)).toMatchObject([{ credentialId: 'mine', signCount: 3 }]);
    /* RED WHEN: a fault of the disk covers a wallet whose data is whole. */
    for (const [gone] of said.mock.calls) expect(gone).toEqual([]);
  });

  it('stays said when a write that had begun before it completes after it', async () => {
    const { tab, id } = await opened();
    const said = new Promise<void>((resolve) => {
      tab.subscribe(() => {
        if (tab.standing().gone.includes(id)) resolve();
      });
    });
    const writing = rename(tab, id, 'After').catch(() => 'refused');
    browser.factory.deleteDatabase(DB);
    await Promise.all([said, writing]);
    /* RED WHEN: the cover over the last copy goes away on what the deleted database had said. */
    expect(tab.standing().gone).toEqual([id]);
  });

  it('keeps a payment and a passkey that were being written as the data was deleted', async () => {
    const { tab, root, id } = await opened();
    const payment = { kind: sends, sub: ['late'], value: 'sent just now', until: Date.now() + 1 };
    const writing = Promise.all([
      tab.of(id).change([payment], () => ({ put: [payment], answer: 0 })),
      tab.keepPasskey(id, testPasskey('new'))
    ]);
    browser.factory.deleteDatabase(DB);
    await writing;
    await until(tab, (s) => s.gone.includes(id));
    await tab.landWallet({ root, arrived: 'made', seen: [] });
    /* RED WHEN: a payment told as written down is forgotten, and the same payment is not refused. */
    expect(
      tab
        .of(id)
        .drawn(sends)
        ?.map((row) => (row.whole ? row.value : null))
    ).toContain('sent just now');
    /* RED WHEN: a passkey told as kept does not open the wallet. */
    expect(tab.passkeysOf(id).map((p) => p.credentialId)).toEqual(['mine', 'new']);
  });

  it('is never written to by this version where a newer one opened the database first', async () => {
    const { tab, id } = await opened();
    const open = browser.factory.open.bind(browser.factory);
    vi.spyOn(browser.factory, 'open').mockImplementationOnce((...asked) => {
      open(DB, 2).onupgradeneeded = () => undefined;
      return open(...asked);
    });
    browser.closeConnections();
    /* RED WHEN: a version that does not know the newer rows opens them, and writes among them. */
    await expect(rename(tab, id, 'After')).rejects.toBeInstanceOf(Error);
    expect(tab.passkeysOf(id)).toMatchObject([{ credentialId: 'mine' }]);
    expect(tab.standing().gone).toEqual([id]);
  });

  it('gives back what this tab alone holds where another tab kept the wallet meanwhile', async () => {
    const { tab, id } = await opened();
    await browser.raw(DB, 'records', 'readwrite', (s) => s.clear());
    browser.closeConnections();
    const later = browser.tab();
    /* RED WHEN: the payment this tab knew of is known nowhere once the connection is back. */
    await vi.waitFor(async () => {
      expect(await later.openRoot(id)).toBeDefined();
      expect(later.of(id).drawn(sends)).toMatchObject([{ value: 'on its way' }]);
    });
    expect(tab.of(id).drawn(sends)).toMatchObject([{ value: 'on its way' }]);
  });

  it('is said where the connection was closed first and the data is not there after it', async () => {
    const { tab, id } = await opened();
    vi.spyOn(browser.factory, 'open').mockImplementationOnce((database) => new IDBFactory().open(database));
    browser.closeConnections();
    await until(tab, (s) => s.gone.includes(id));
    await expect(tab.of(id).read([name])).rejects.toMatchObject({ code: 'gone' });
    stillThere(tab, id);
  });

  it('is not let go by a lock, since this tab may hold the last copy', async () => {
    const { tab, root, id } = await opened();
    await browser.clearSiteData();
    await until(tab, (s) => s.gone.includes(id));
    tab.closeRoot(id);
    stillThere(tab, id);
    await tab.landWallet({ root, arrived: 'made', seen: [] });
    expect(tab.of(id).drawn(sends)).toMatchObject([{ value: 'on its way' }]);
  });

  it('opens afresh where no wallet was open, since nothing could be lost', async () => {
    const { tab, id } = await opened();
    tab.closeRoot(id);
    await browser.clearSiteData();
    await vi.waitFor(() => {
      expect(tab.wallets()).toEqual([]);
    });
    expect(tab.standing()).toMatchObject({ state: 'open', gone: [] });
  });
});

it('forgets a wallet at once, though another tab holds the cache', async () => {
  const tab = browser.tab();
  const id = await tab.landWallet({ root: newSecret(), arrived: 'made', passkeys: [testPasskey('first')], seen: [] });
  await tab.of(id).cache.step(['checkpoints'], 'readwrite', ({ done }) => {
    done(0);
  });
  const letGo = await browser.stopATab(CACHE, ['checkpoints']);
  const forgot = tab.forgetWallet(id).then(() => 'forgotten');
  /* RED WHEN: the root stays open until another tab lets go of the cache. */
  expect(await Promise.race([forgot, new Promise((resolve) => setTimeout(resolve, 500, 'still waiting'))])).toBe(
    'forgotten'
  );
  letGo();
});
