// The end of a sitting: the screen is covered first, and the root goes only once it is seen to be kept in this browser.
import { namesItsPasskeys, StorageError, walletIdOf } from 'midnight-identity/store';
import type { Dispatch, SetStateAction } from 'react';
import { useEffect } from 'react';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import type { Phase } from './phase.js';
import { derivePhase, phaseAfter } from './phase.js';

const LOOKS_AGAIN_AFTER_MS = 1_000;

/**
 * The phase that a lock leads to. An open wallet goes behind the cover, and one found gone asks for its passkey again.
 */
export function phaseLocked(now: Phase, itself: boolean): Phase {
  const after = phaseAfter(now, walletStore().standing(), false);
  if (after.name === 'gone') return { ...after, proved: false };
  if (after.name === 'locking') return after;
  if (after.name !== 'unlocked') return derivePhase();
  return { name: 'locking', identity: after.identity, secret: after.secret, itself };
}

/**
 * Whether this tab may forget the wallet's passkeys. It may not while a damaged entry of the row could be a passkey
 * that only this tab knows.
 */
const namesEveryPasskey = (id: string): boolean => {
  const store = walletStore();
  const row = store.wallets().find((wallet) => wallet.id === id);
  if (row === undefined || namesItsPasskeys(row)) return true;
  return store.passkeysOf(id).every((held) => row.passkeys.some((named) => named.credentialId === held.credentialId));
};

/** Behind the cover: opens the kept wallet once more, and lets go of the root only when it comes out the same. */
export function useLetGoOnceKept(phase: Phase, setPhase: Dispatch<SetStateAction<Phase>>): void {
  useEffect(() => {
    if (phase.name !== 'locking') return undefined;
    let again: ReturnType<typeof setTimeout> | undefined;
    let left = false;
    const { identity, secret, itself } = phase;
    const turnTo = (next: () => Phase): void => {
      if (!left) setPhase((now) => (now === phase ? next() : now));
    };
    const look = async (): Promise<void> => {
      const store = walletStore();
      const id = walletIdOf(secret);
      try {
        await store.openRoot(id);
        if (!namesEveryPasskey(id))
          throw new StorageError('damaged', 'A passkey of it cannot be read in this browser.');
        turnTo(() => {
          const next = derivePhase();
          return next.name === 'locked' && itself ? { ...next, itself } : next;
        });
      } catch (cause) {
        const code = cause instanceof StorageError ? cause.code : null;
        if (code === 'unopenable' || code === 'damaged')
          turnTo(() => ({ name: 'gone', identity, secret, proved: false, wontOpen: true }));
        // A newer version keeps it: this one only cannot read it.
        else if (code === 'newer') turnTo(derivePhase);
        else {
          turnTo(() => phaseAfter(phase, walletStore().standing(), false));
          if (!left) again = setTimeout(() => void look(), LOOKS_AGAIN_AFTER_MS);
        }
      }
    };
    void look();
    return () => {
      left = true;
      clearTimeout(again);
    };
  }, [phase, setPhase]);
}
