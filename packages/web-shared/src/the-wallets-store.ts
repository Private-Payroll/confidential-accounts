/** The one store of this page: the wallet's own, or the company's page's, which holds no wallet. */
import { openWalletStore, type StoreOptions, type WalletStore } from 'midnight-identity/store';

import { PAYROLL_CACHES, PAYROLL_KINDS } from './kinds-in-the-wallets-store.js';

let opened: WalletStore | null = null;

/** Opens the store. The wallet calls it once, before anything is drawn; a test calls it for each browser it makes. */
export function openTheStore(factory?: StoreOptions['factory']): WalletStore {
  opened?.close();
  opened = openWalletStore({
    kinds: PAYROLL_KINDS,
    cacheStores: Object.values(PAYROLL_CACHES),
    ...(factory === undefined ? {} : { factory })
  });
  return opened;
}

/** The page's one store; a page that opened none by now, as the company's does not, opens it here. */
export const walletStore = (): WalletStore => opened ?? openTheStore();
