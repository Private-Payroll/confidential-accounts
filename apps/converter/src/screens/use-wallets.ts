/** Ours, which is always here, and Lace, whose code is loaded only when it may be asked. */
import { useCallback, useEffect, useRef, useState } from 'react';

import type { LacePresence } from '../wallets/lace-here.js';
import type { PageWallet, WalletName } from '../wallets/wallet.js';

export interface Wallets {
  readonly ours: PageWallet;
  /** `presence` is asked each time it is shown, since Lace may put itself in the page after the page has loaded. */
  readonly lace: { readonly presence: () => LacePresence; readonly load: () => Promise<PageWallet | null> };
}

/** @param wanted whether Lace may be asked soon: its choice is on screen, or a payment of its own is unfinished */
export function useWallets({ ours, lace }: Wallets, wanted: boolean) {
  const [loaded, setLoaded] = useState<PageWallet | null>(null);
  const presence = lace.presence();
  const { load } = lace;
  /* The page makes one Lace only. A second one would not be the one the person connected. */
  const loading = useRef<Promise<PageWallet | null>>(undefined);
  useEffect(() => {
    if (wanted && presence === 'here') void (loading.current ??= load()).then(setLoaded);
  }, [wanted, presence, load]);
  const named = useCallback((name: WalletName) => (name === 'ours' ? ours : loaded), [ours, loaded]);
  return { ours, lace: loaded, presence, named };
}
