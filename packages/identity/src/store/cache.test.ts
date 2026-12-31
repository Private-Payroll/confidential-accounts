/** A cache loses nothing but time: it refuses nobody, and one saved state's key opens saved states alone. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { identityFromSecret, newSecret } from '../keys/derivation.js';
import { type TestBrowser, testBrowser, testPasskey } from './browser-store.test-support.js';
import { openWalletCache, savedStateKeyOf } from './index.js';
import { openRow, recordsKeyOf, sealRow } from './seal-row.js';

const CACHE = 'midnight-wallet-cache';
let browser: TestBrowser;
let warned: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  browser = testBrowser();
  warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  browser.close();
  vi.restoreAllMocks();
});
const factory = () => browser.factory;

it('keeps a saved state that opens for its own wallet, name and key, and for nothing else', async () => {
  const identity = identityFromSecret(newSecret());
  const key = savedStateKeyOf(identity);
  const cache = openWalletCache([], factory);
  await cache.of('a').saveState(key, '0', { coins: 1 });
  expect(await cache.of('a').savedState(key, '0')).toEqual({ coins: 1 });
  expect(await cache.of('a').savedState(key, '1')).toBeUndefined();
  expect(warned).not.toHaveBeenCalled();

  const row: unknown = await browser.raw(CACHE, 'checkpoints', 'readonly', (s) => s.get(['a', '0']));
  await browser.raw(CACHE, 'checkpoints', 'readwrite', (s) => s.put(row, ['b', '0']));
  expect(await cache.of('b').savedState(key, '0')).toBeUndefined();
  expect(warned).toHaveBeenCalledOnce();

  /* RED WHEN: the two labels are one, so the key handed to other code opens the wallet's records. */
  const records = recordsKeyOf(identity);
  expect(() => openRow(key, 'x', sealRow(records, 'x', 1))).toThrow(expect.objectContaining({ code: 'unopenable' }));
  expect(() => openRow(records, 'x', sealRow(key, 'x', 1))).toThrow(expect.objectContaining({ code: 'unopenable' }));
  cache.close();
});

it('deletes the one saved state it is asked to', async () => {
  const key = savedStateKeyOf(identityFromSecret(newSecret()));
  const cache = openWalletCache([], factory);
  await cache.of('a').saveState(key, '0', 'first');
  await cache.of('a').saveState(key, '1', 'second');
  await cache.of('b').saveState(key, '0', 'another');
  await cache.of('a').dropState('0');
  /* RED WHEN: a dropped state opens again, or another account's or another wallet's goes with it. */
  expect(await cache.of('a').savedState(key, '0')).toBeUndefined();
  expect(await cache.of('a').savedState(key, '1')).toBe('second');
  expect(await cache.of('b').savedState(key, '0')).toBe('another');
  cache.close();
});

it('changes a saved state in the transaction that reads it, so that nothing saved meanwhile is written over', async () => {
  const key = savedStateKeyOf(identityFromSecret(newSecret()));
  const cache = openWalletCache([], factory);
  const one = cache.of('a');
  await one.changeState(key, '0', () => 'made of nothing');
  expect(await one.savedState(key, '0')).toBeUndefined();
  await one.saveState(key, '0', 1);
  /* RED WHEN: the two are read before either is written, and one change is lost. */
  const more = (value: unknown) => Number(value) + 1;
  await Promise.all([one.changeState(key, '0', more), one.changeState(key, '0', more)]);
  expect(await one.savedState(key, '0')).toBe(3);
  await one.changeState(key, '0', () => undefined);
  expect(await one.savedState(key, '0')).toBe(3);
  cache.close();
});

it('answers undefined and says why when it cannot be read or kept', async () => {
  const cache = openWalletCache([], () => {
    throw new DOMException('', 'SecurityError');
  });
  await cache.of('a').saveState(savedStateKeyOf(identityFromSecret(newSecret())), '0', 1);
  expect(
    await cache.of('a').step(['checkpoints'], 'readonly', ({ done }) => {
      done(1);
    })
  ).toBeUndefined();
  expect(warned).toHaveBeenCalledTimes(2);
});

it('gains a store that a later build names, and keeps what it had', async () => {
  const before = openWalletCache(['one'], factory);
  await before.of('a').step<void>(['one'], 'readwrite', ({ rows, done }) => {
    rows('one').put('kept', 'k');
    done();
  });
  const after = openWalletCache(['one', 'two'], factory);
  const read = (cache: typeof after, store: string) =>
    cache.of('a').step<unknown>([store], 'readonly', ({ rows, read: get, done }) => {
      get(rows(store).get('k'), done);
    });
  expect(await read(after, 'one')).toBe('kept');
  expect(await read(after, 'two')).toBeUndefined();
  expect(await read(before, 'one')).toBe('kept');
  expect(warned).not.toHaveBeenCalled();
  before.close();
  after.close();
});

it('is cleared of a wallet that is forgotten, and at the next opening of one saved after that', async () => {
  const tab = browser.tab({ cacheStores: ['tree'] });
  const root = newSecret();
  const id = await tab.landWallet({ root, arrived: 'made', passkeys: [testPasskey('first')], seen: [] });
  const key = savedStateKeyOf(identityFromSecret(root));
  const count = () => browser.raw(CACHE, 'checkpoints', 'readonly', (s) => s.count());
  await tab.of(id).cache.saveState(key, '0', 1);
  await tab.forgetWallet(id);
  expect(await count()).toBe(0);

  await tab.of(id).cache.saveState(key, '0', 'late');
  await tab.of('page').cache.saveState(key, '0', 'of the page');
  await browser.tab({ cacheStores: ['tree'] }).ready();
  await vi.waitFor(async () => {
    expect(await count()).toBe(1);
  });
  expect(await tab.of('page').cache.savedState(key, '0')).toBe('of the page');
});
