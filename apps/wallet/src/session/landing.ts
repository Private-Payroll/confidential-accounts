// Making a wallet in this browser, or giving a stored one a new passkey.
import { identityFromSecret, newSecret } from 'midnight-identity';
import { StorageError } from 'midnight-identity/store';
import { useCallback } from 'react';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { namedAs, nameWallet, walletNameOf } from '../accounts/wallet-names.js';
import { heldWallets, openWallet, openWalletId } from '../accounts/wallets-held.js';
import { FRAMED_BY } from './framed-by.js';
import type { Hand } from './hand.js';
import { ceremony } from './hand.js';
import { makePasskey } from './passkey-made.js';
import { brokenBy, derivePhase } from './phase.js';

/**
 * Settles the name of a wallet that has just landed, and answers it: the one typed, or the one it had. A new wallet lands
 * with it; one that was here already kept its own until now.
 */
export async function settleWalletName(walletId: string, given: string | undefined): Promise<string | null> {
  const asked = (given ?? '').trim();
  const before = walletNameOf(walletId);
  if (asked === '' || asked === before) return before;
  try {
    await nameWallet(walletId, asked);
  } catch (cause) {
    console.warn('The name of this wallet was not saved.', cause); // the wallet is kept, and it can be named again
  }
  return asked;
}

/** Makes a new wallet and its first passkey. */
export function useCreateAccount(hand: Hand) {
  return useCallback(
    async (walletName?: string) => {
      const seen = heldWallets().map(({ id }) => id);
      await ceremony(hand, async () => {
        const passkey = await makePasskey(hand.challenges, {
          walletName: walletName ?? null,
          allowFramedBy: FRAMED_BY
        });
        const secret = newSecret();
        const records = namedAs(walletName);
        openWallet(
          await walletStore().landWallet({ root: secret, arrived: 'made', passkeys: [passkey], records, seen })
        );
        hand.setPhase({ name: 'unlocked', identity: identityFromSecret(secret), secret });
      });
    },
    [hand]
  );
}

/** Makes a new passkey for the stored wallet and opens it. */
export function useAdoptPasskey(hand: Hand) {
  const { challenges, setPhase } = hand;
  return useCallback(async () => {
    // Read before the first await: another window may turn to another wallet.
    const here = openWalletId();
    const store = walletStore();
    await ceremony(hand, async () => {
      try {
        // Opened before the prompt, so a wallet that cannot open gets no passkey, and again once there is one.
        await store.openRoot(here);
        store.closeRoot(here);
        const passkey = await makePasskey(challenges, {
          walletName: walletNameOf(here),
          what: 'new passkey',
          existing: store.passkeysOf(here).map((p) => p.credentialId)
        });
        await store.keepPasskey(here, passkey);
        const secret = await store.openRoot(here);
        setPhase({ name: 'unlocked', identity: identityFromSecret(secret), secret });
      } catch (cause) {
        if (cause instanceof StorageError) setPhase(brokenBy(cause, here) ?? derivePhase());
        throw cause;
      }
    });
  }, [challenges, hand, setPhase]);
}
