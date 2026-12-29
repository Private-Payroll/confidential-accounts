// Asking the browser not to clear the wallet by itself, and what it answered.
import { useEffect, useState } from 'react';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

/** Asks, unless the browser has agreed already. Nothing waits for it, and a no changes nothing. */
export function askToBeKept(): void {
  const store = walletStore();
  store
    .isPersisted()
    .then(async (agreed) => agreed || (await store.askToPersist()))
    .catch((cause: unknown) => {
      console.warn('The browser was not asked to keep this wallet.', cause);
    });
}

/** Whether the browser has agreed; null while it has not answered, or where it does not say. */
export function useKeptByTheBrowser(): boolean | null {
  const [agreed, setAgreed] = useState<boolean | null>(null);
  useEffect(() => {
    let shown = true;
    walletStore()
      .isPersisted()
      .then(
        (answer) => {
          if (shown) setAgreed(answer);
        },
        (cause: unknown) => {
          console.warn('The browser does not say whether it keeps this wallet.', cause);
        }
      );
    return () => {
      shown = false;
    };
  }, []);
  return agreed;
}
