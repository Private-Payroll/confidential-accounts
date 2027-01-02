// A second passkey for the open wallet, made only after one that it has.
import { walletIdOf } from 'midnight-identity/store';
import { useCallback, useEffect, useRef, useState } from 'react';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { walletNameOf } from '../accounts/wallet-names.js';
import type { AskAgain } from './ask-again.js';
import { isInUse } from './ask-again.js';
import type { Hand } from './hand.js';
import { ceremony } from './hand.js';
import { makePasskey } from './passkey-made.js';
import type { Phase } from './phase.js';
import type { Proved } from './proved.js';
import { SERVES_FOR_MS } from './proved.js';

const LOOKS_EVERY_MS = 1_000;

/**
 * Another passkey takes two presses, since a browser may show only one passkey prompt for a press: first a passkey the
 * wallet has, then the new one.
 */
export function useAnotherPasskey(hand: Hand, phase: Phase, askAgain: AskAgain) {
  const proved = useRef<Proved<'make-passkey'> | null>(null);
  const [mayMake, setMayMake] = useState(false);
  /** Which request a proof belongs to: a request that was given up in the meantime brings none. */
  const asking = useRef(0);

  /** Gives the proof up, so that whoever comes next is asked again. */
  const dropAnotherPasskey = useCallback((): void => {
    asking.current += 1;
    proved.current = null;
    setMayMake(false);
  }, []);

  // It goes when nobody is looking, and after a minute whatever is done meanwhile.
  useEffect(() => {
    if (!mayMake) return undefined;
    const since = Date.now();
    const look = (): void => {
      if (document.visibilityState === 'hidden' || Math.abs(Date.now() - since) >= SERVES_FOR_MS) dropAnotherPasskey();
    };
    document.addEventListener('visibilitychange', look);
    const looking = setInterval(look, LOOKS_EVERY_MS);
    return () => {
      document.removeEventListener('visibilitychange', look);
      clearInterval(looking);
    };
  }, [mayMake, dropAnotherPasskey]);

  /** Asks for one the wallet has; false when it was not used. */
  const allowAnotherPasskey = useCallback(async (): Promise<boolean> => {
    dropAnotherPasskey();
    const mine = asking.current;
    const proof = await askAgain('make-passkey');
    if (proof === null || asking.current !== mine) return false;
    proved.current = proof;
    setMayMake(true);
    return true;
  }, [askAgain, dropAnotherPasskey]);

  /** Makes it, after `allowAnotherPasskey`; false when it was not made, which `error` then says. */
  const makeAnotherPasskey = useCallback(async (): Promise<boolean> => {
    const by = proved.current;
    if (by === null || !isInUse(phase)) return false;
    dropAnotherPasskey();
    const walletId = walletIdOf(phase.secret);
    const store = walletStore();
    let made = false;
    await ceremony(hand, async () => {
      const passkey = await makePasskey(hand.challenges, by, {
        walletId,
        walletName: walletNameOf(walletId),
        what: 'another passkey',
        existing: store.passkeysOf(walletId).map((p) => p.credentialId)
      });
      await store.keepPasskey(walletId, passkey);
      made = true;
    });
    return made;
  }, [dropAnotherPasskey, hand, phase]);
  return { allowAnotherPasskey, dropAnotherPasskey, makeAnotherPasskey, mayMakeAnother: mayMake };
}
