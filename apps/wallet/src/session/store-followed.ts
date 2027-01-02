// Keeps the phase true to the store as it changes, here or in another tab.
import { walletIdOf } from 'midnight-identity/store';
import { useCallback, useEffect, useRef } from 'react';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import type { Hand } from './hand.js';
import type { Phase } from './phase.js';
import { phaseAfter } from './phase.js';

/** Follows the store, and answers how to try again when it did not open. */
export function useStoreFollowed({ sayNow, setError, setPhase }: Hand, phase: Phase, busy: string | null) {
  const now = useRef({ phase, busy });
  useEffect(() => {
    now.current = { phase, busy };
  });
  useEffect(() => {
    const store = walletStore();
    const follow = (): void => {
      // Read at the moment the store changes: a wallet that was forgotten may be back before the screen is drawn.
      const standing = store.standing();
      const { phase: open, busy: running } = now.current;
      if ('secret' in open && standing.forgotten.includes(walletIdOf(open.secret)))
        setError(sayNow.current('store.forgotten'));
      setPhase((was) => phaseAfter(was, standing, running !== null));
    };
    const stop = store.subscribe(follow);
    follow();
    return stop;
  }, [sayNow, setError, setPhase]);
  // What changed while a ceremony ran is looked at once it is over.
  useEffect(() => {
    if (busy === null) setPhase((was) => phaseAfter(was, walletStore().standing(), false));
  }, [busy, setPhase]);

  return useCallback(() => {
    walletStore()
      .ready()
      .catch(() => {
        // Why is in the store's standing, which the screen draws.
      });
  }, []);
}
