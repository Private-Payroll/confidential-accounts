// Turning from one wallet in this browser to another, locking and forgetting.
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { walletNameOf } from '../accounts/wallet-names.js';
import { openWallet, openWalletId } from '../accounts/wallets-held.js';
import { whyIn } from '../lib/storage-words.js';
import type { Hand } from './hand.js';
import type { HeldWalletView, Phase } from './phase.js';
import { derivePhase, phaseAfter, walletOf } from './phase.js';

/** The wallets held, and locking, switching and forgetting them. */
export function useSwitching({ sayNow, setError, setPhase }: Hand, phase: Phase) {
  const store = walletStore();
  const held = useSyncExternalStore(store.subscribe, store.wallets);

  const lock = useCallback(() => {
    setError(null);
    // A wallet this browser no longer holds is not locked away: its cover stays.
    setPhase((now) => {
      const after = phaseAfter(now, walletStore().standing(), false);
      return after.name === 'gone' ? after : derivePhase();
    });
  }, [setError, setPhase]);

  const removeWallet = useCallback(
    async (walletId: string): Promise<void> => {
      setError(null);
      try {
        await walletStore().forgetWallet(walletId);
      } catch (cause) {
        setError(whyIn(sayNow.current, cause));
        return;
      }
      setPhase(derivePhase());
    },
    [sayNow, setError, setPhase]
  );

  const startOver = useCallback(() => {
    void removeWallet(walletOf(phase));
  }, [phase, removeWallet]);

  const switchTo = useCallback(
    (walletId: string): Phase => {
      setError(null);
      openWallet(walletId);
      const phaseAfterIt = derivePhase();
      setPhase(phaseAfterIt);
      return phaseAfterIt;
    },
    [setError, setPhase]
  );

  const wallets = useMemo<readonly HeldWalletView[]>(() => {
    // Made again when the window turns to another wallet, and at every change in the store, which makes a new list.
    void phase;
    const current = openWalletId();
    return held.map(({ id }) => ({ id, name: walletNameOf(id), current: id === current }));
  }, [held, phase]);

  return { lock, removeWallet, startOver, switchTo, wallets };
}
