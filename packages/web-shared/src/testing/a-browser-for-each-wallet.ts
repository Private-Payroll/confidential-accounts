/**
 * Stands in for the page's store where a test runs a page, or acts for wallets nobody landed: each wallet has a browser of
 * its own, and so has the page. `vi.mock` of `the-wallets-store.js` answers this module.
 */
import { OF_THE_PAGE, openWalletStore, type RecordsOfOne, type StoreOptions } from 'midnight-identity/store';

import { PAYROLL_CACHES, PAYROLL_KINDS } from '../kinds-in-the-wallets-store.js';
import { recordsOfAWallet } from './records-here.js';

/* Held by the module, so every file that stands it in shares one. */
const kept = new Map<string, RecordsOfOne>();

export function openTheStore(factory?: StoreOptions['factory']): void {
  const cacheStores = Object.values(PAYROLL_CACHES);
  const store = openWalletStore({ kinds: PAYROLL_KINDS, cacheStores, ...(factory === undefined ? {} : { factory }) });
  kept.set(OF_THE_PAGE, store.of(OF_THE_PAGE));
}

export const walletStore = () => ({
  of: (id: string): RecordsOfOne => {
    const its = kept.get(id) ?? recordsOfAWallet();
    kept.set(id, its);
    return its;
  }
});
