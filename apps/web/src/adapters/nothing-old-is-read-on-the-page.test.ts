/** The company's page in a browser that holds what an earlier version kept: it opens its own store once, and reads none of it. */
import { testBrowser } from 'midnight-identity/store/browser-store.test-support';
import type { Hex } from 'vaults-core/core/crypto.js';
import { companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import { holdTheCompanyKey } from 'vaults-web-shared/keys-released-here.js';
import { openTheStore } from 'vaults-web-shared/the-wallets-store.js';
import { coinsKeptOnThisDevice } from 'vaults-web-shared/vault-coins-kept-here.js';
import { afterEach, expect, it, vi } from 'vitest';

import { keptOnThisPage, treeKeptOnThisPage } from './kept-on-this-page.js';

vi.unmock('vaults-web-shared/the-wallets-store.js');
afterEach(() => {
  vi.unstubAllGlobals();
});

const OLD = ['vault-operations-in-flight', 'record-tree-kept'];
const COMPANY = 'acc_acme';

it('opens its store once for everything it keeps, and leaves the old databases as they are', async () => {
  const { factory } = testBrowser();
  for (const name of OLD)
    await new Promise<void>((resolve) => {
      const request = factory.open(name, 1);
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
    });
  const opened = vi.spyOn(factory, 'open');
  vi.stubGlobal('indexedDB', factory);
  openTheStore();
  holdTheCompanyKey({
    accountId: COMPANY,
    key: '7c'.repeat(32) as Hex,
    label: companyLabelFrom(`co_${'c1'.repeat(32)}`),
    account: null,
    committeeKey: null
  });
  const coins = coinsKeptOnThisDevice(keptOnThisPage(), { wrappingSecret: '4d'.repeat(32) as Hex });
  const coin = { nonce: '01'.repeat(32), token: '9d'.repeat(32), value: '7' };
  await coins.keep('ab'.repeat(32), [coin]);
  expect(await coins.coins('ab'.repeat(32))).toEqual({ coins: [coin], unread: 0 });
  const { windows, headers, checked } = treeKeptOnThisPage();
  const window = { head: '1a'.repeat(32), seq: 0, seconds: 3600 };
  await windows.write(COMPANY, window);
  expect(await treeKeptOnThisPage().windows.read(COMPANY)).toEqual(window);
  expect([await checked.read(COMPANY), await headers.at(COMPANY, 0)]).toEqual([null, []]);
  const names = opened.mock.calls.map(([name]) => name);
  /* RED WHEN: a part of the page opens a store of its own, or an old one. */
  expect(names.filter((name) => name === 'midnight-wallet')).toHaveLength(1);
  expect(new Set(names)).toEqual(new Set(['midnight-wallet', 'midnight-wallet-cache']));
});
