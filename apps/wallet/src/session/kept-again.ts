// Keeping a wallet here again after its data was taken from under this tab, once a passkey of it is proved.
import { walletIdOf } from 'midnight-identity/store';
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { openWallet } from '../accounts/wallets-held.js';
import type { Hand } from './hand.js';
import { ceremony } from './hand.js';
import { provePasskey } from './passkey-asked.js';
import type { Phase } from './phase.js';
import { derivePhase } from './phase.js';

/** The two steps of the cover: proving a passkey this tab still holds, then keeping the wallet. */
export function useKeptAgain(hand: Hand, phase: Phase) {
  const { challenges, sayNow, setBusy, setPhase } = hand;
  const gone = phase.name === 'gone';
  /** Whether the cover came back over the wallet since its keeping began. */
  const coveredSince = useRef(false);
  useLayoutEffect(() => {
    if (phase.name === 'gone' && !phase.proved) coveredSince.current = true;
  }, [phase]);
  // The root is in this page alone, so the browser asks before a reload or a closed tab takes it.
  useEffect(() => {
    if (!gone) return;
    const ask = (leaving: Event): void => {
      leaving.preventDefault();
    };
    window.addEventListener('beforeunload', ask);
    return () => {
      window.removeEventListener('beforeunload', ask);
    };
  }, [gone]);
  const proveItIsYou = useCallback(async () => {
    if (phase.name !== 'gone') return;
    const passkeys = walletStore().passkeysOf(walletIdOf(phase.secret));
    if (passkeys.length === 0) return;
    await ceremony(hand, async () => {
      await provePasskey(challenges, passkeys, (credentialId) => {
        const passkey = passkeys.find((p) => p.credentialId === credentialId);
        if (passkey === undefined) throw new Error(sayNow.current('gone.other-passkey'));
        return { passkey };
      });
      setPhase((now) => (now.name === 'gone' ? { ...now, proved: true } : now));
    });
  }, [challenges, hand, phase, sayNow, setPhase]);

  const keepHereAgain = useCallback(async () => {
    if (phase.name !== 'gone' || !phase.proved) return;
    const { identity, secret } = phase;
    coveredSince.current = false;
    await ceremony(hand, async () => {
      setBusy(sayNow.current('gone.keeping'));
      // It brings its own passkeys and records back, and it is no new wallet: nothing here has to have been seen.
      openWallet(await walletStore().landWallet({ root: secret, arrived: 'made', seen: [] }));
      // Kept and not opened when its five minutes passed meanwhile: nobody is there.
      setPhase(coveredSince.current ? derivePhase() : { name: 'unlocked', identity, secret });
    });
  }, [hand, phase, sayNow, setBusy, setPhase]);

  return { proveItIsYou, keepHereAgain };
}
