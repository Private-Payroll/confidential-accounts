// Opening a stored wallet with its passkey.
import type { Passkey } from 'midnight-identity';
import { identityFromSecret } from 'midnight-identity';
import { passkeyParted, StorageError, WalletKinds } from 'midnight-identity/store';
import { useCallback } from 'react';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { walletNameOf } from '../accounts/wallet-names.js';
import { openWallet, openWalletId } from '../accounts/wallets-held.js';
import type { Hand } from './hand.js';
import { ceremony } from './hand.js';
import { askToBeKept } from './kept-by-the-browser.js';
import { provePasskey } from './passkey-asked.js';
import type { PasskeyRefused } from './phase.js';
import { brokenBy, derivePhase, describeWhatIsHeld } from './phase.js';

// A passkey refused for the wallet a window named.
class NotThatWallet extends Error {
  constructor(
    readonly why: PasskeyRefused,
    message: string
  ) {
    super(message);
  }
}

/** The wallet that a passkey opens. One wallet's unreadable entries stop no other. */
function ownerOf(credentialId: string): { readonly walletId: string; readonly passkey: Passkey } {
  const store = walletStore();
  for (const { id } of store.wallets()) {
    const passkey = store.passkeysOf(id).find((p) => p.credentialId === credentialId);
    if (passkey !== undefined) return { walletId: id, passkey };
  }
  throw new Error(
    'that passkey does not open any wallet in this browser. ' +
      describeWhatIsHeld() +
      (store.wallets().some((wallet) => wallet.passkeysDamaged > 0)
        ? ' One of them has a passkey entry here that cannot be read, so it may be that one: make a new passkey for it.'
        : '') +
      ' If the wallet was made or kept somewhere else, this machine needs it ' +
      'moved onto it first — from your recovery pieces, or from the device ' +
      'that has it.'
  );
}

/** Saves what a sign-in changed of its passkey. An unlock never waits for it, nor fails by it. */
export function saveSignIn(walletId: string, passkey: Passkey): void {
  const row = { kind: WalletKinds.passkeyUse, sub: [passkey.credentialId] };
  const value = passkeyParted(passkey).use;
  walletStore()
    .of(walletId)
    .change([row], () => ({ put: [{ ...row, value }], answer: undefined }), { onlyIfThereIsRoom: true })
    .catch((cause: unknown) => {
      console.warn('What this sign-in changed of its passkey was not saved.', cause);
    });
}

/** Opens the wallet the chosen passkey belongs to. */
export function useUnlock(hand: Hand) {
  const { challenges, sayNow, setPasskeyRefused, setPhase } = hand;

  return useCallback(
    async (options?: { onlyTheOpenWallet?: boolean; onlyThatWallet?: boolean }) => {
      setPasskeyRefused(null);
      // Read before the first await, so the passkeys offered belong to the wallet the press switched to.
      const opening = openWalletId();
      const store = walletStore();
      const failed = (cause: unknown): void => {
        if (cause instanceof NotThatWallet) setPasskeyRefused(cause.why);
        if (cause instanceof StorageError) setPhase(brokenBy(cause, openWalletId()) ?? derivePhase());
      };
      await ceremony(
        hand,
        async () => {
          const allow = options?.onlyTheOpenWallet ? store.passkeysOf(opening).map((p) => p.credentialId) : undefined;
          const wallet = walletNameOf(opening) ?? sayNow.current('ask.wallet.this-one');
          const named = options?.onlyThatWallet === true && allow !== undefined;
          // An empty list offers any passkey for this site, so it is never sent for a named wallet.
          if (named && allow.length === 0)
            throw new NotThatWallet('none-here', sayNow.current('ask.passkey.none-here', { wallet }));
          const { found, passkey } = await provePasskey(challenges, allow, (credentialId) => {
            const owner = ownerOf(credentialId);
            // A browser that ignored the list must not answer an ask from a wallet the person did not choose.
            if (named && owner.walletId !== opening)
              throw new NotThatWallet('other-wallet', sayNow.current('ask.passkey.other-wallet', { wallet }));
            return owner;
          });
          // Turned to first: if this wallet will not open, the screen that offers to forget it must mean this one.
          openWallet(found.walletId);
          const secret = await store.openRoot(found.walletId);
          saveSignIn(found.walletId, passkey);
          askToBeKept();
          setPhase({ name: 'unlocked', identity: identityFromSecret(secret), secret });
        },
        failed
      );
    },
    [challenges, hand, sayNow, setPasskeyRefused, setPhase]
  );
}
