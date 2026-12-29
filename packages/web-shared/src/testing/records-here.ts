/** The store's records for a test: a browser of its own, or another tab of one the test holds. */
import { newSecret } from 'midnight-identity/keys/derivation';
import { OF_THE_PAGE, type RecordsOfOne } from 'midnight-identity/store';
import { type TestBrowser, testBrowser, testPasskey } from 'midnight-identity/store/browser-store.test-support';

import { PAYROLL_CACHES, PAYROLL_KINDS } from '../kinds-in-the-wallets-store.js';

const tabOf = (browser: TestBrowser) =>
  browser.tab({ kinds: PAYROLL_KINDS, cacheStores: Object.values(PAYROLL_CACHES) });

/** A tab of `browser`, as payroll opens the store in it. */
export const recordsHere = (browser: TestBrowser = testBrowser()): RecordsOfOne => tabOf(browser).of(OF_THE_PAGE);

/** An open wallet's records in a browser of its own, its sealed ones too; the wallet lands at the first read or change. */
export const recordsOfAWallet = (): RecordsOfOne => {
  const tab = tabOf(testBrowser());
  let landed: Promise<RecordsOfOne> | null = null;
  const its = (): Promise<RecordsOfOne> =>
    (landed ??= (async () => {
      const passkeys = [testPasskey('cred-1')];
      const id = await tab.landWallet({ root: newSecret(), arrived: 'made', passkeys, records: [], seen: [] });
      await tab.openRoot(id);
      return tab.of(id);
    })());
  return {
    ...tab.of(OF_THE_PAGE),
    read: async (names) => (await its()).read(names),
    change: async (names, decide, worth) => (await its()).change(names, decide, worth)
  };
};
