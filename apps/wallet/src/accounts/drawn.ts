/** A kind of record as the screens draw it: from memory, and drawn again when it changes, here or in another tab. */
import { type FoundRow, WalletKinds } from 'midnight-identity/store';
import { useSyncExternalStore } from 'react';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

export const useDrawn = (id: string, kind: keyof typeof WalletKinds): readonly FoundRow[] | null => {
  const store = walletStore();
  return useSyncExternalStore(store.subscribe, () => store.of(id).drawn(WalletKinds[kind]));
};
