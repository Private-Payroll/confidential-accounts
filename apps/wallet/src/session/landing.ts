// Making a wallet in this browser.
import { identityFromSecret } from 'midnight-identity';
import { walletIdOf } from 'midnight-identity/store';
import { useCallback, useState } from 'react';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { namedAs, nameWallet, walletNameOf } from '../accounts/wallet-names.js';
import { heldWallets, openWallet } from '../accounts/wallets-held.js';
import { newRoot } from './arriving.js';
import { FRAMED_BY } from './framed-by.js';
import type { Hand } from './hand.js';
import { ceremony } from './hand.js';
import { makePasskey } from './passkey-made.js';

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

/** Makes a new wallet and its first passkey, and holds which was made until its owner has been offered its words. */
export function useCreateAccount(hand: Hand) {
  const [justMade, setJustMade] = useState<string | null>(null);
  const wordsOffered = useCallback(() => {
    setJustMade(null);
  }, []);
  const createAccount = useCallback(
    async (walletName?: string): Promise<string | null> => {
      let made: string | null = null;
      const seen = heldWallets().map(({ id }) => id);
      await ceremony(hand, async () => {
        const root = newRoot();
        const { secret } = root;
        const passkey = await makePasskey(hand.challenges, root, {
          walletId: walletIdOf(secret),
          walletName: walletName ?? null,
          allowFramedBy: FRAMED_BY
        });
        const records = namedAs(walletName);
        const walletId = await walletStore().landWallet({
          root: secret,
          arrived: 'made',
          passkeys: [passkey],
          records,
          seen
        });
        openWallet(walletId);
        setJustMade(walletId);
        made = walletId;
        hand.setPhase({ name: 'unlocked', identity: identityFromSecret(secret), secret });
      });
      return made;
    },
    [hand]
  );
  return { createAccount, justMade, wordsOffered };
}
