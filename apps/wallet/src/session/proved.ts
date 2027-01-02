// Proof that a passkey was asked again inside an open wallet: a value that only that request can make, and that can be
// used once.
import type { ChallengeStore, Passkey } from 'midnight-identity';
import { PasskeyError } from 'midnight-identity';
import type { useText } from 'vaults-ui';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { walletNameOf } from '../accounts/wallet-names.js';
import { provePasskey } from './passkey-asked.js';

/** What a passkey is asked again for. */
export type AskWhy = 'send' | 'show-words' | 'make-pieces' | 'add-device' | 'make-passkey';

/** How long a proof serves: whoever comes to the wallet later has not used its passkey. */
export const SERVES_FOR_MS = 60_000;

/** A passkey was proved for one wallet and one reason. Its class stays here, so that nothing else can make one. */
class ProvedOnce<Why extends AskWhy> {
  readonly #walletId: string;
  readonly #why: Why;
  readonly #stillOpen: () => boolean;
  readonly #at = Date.now();
  #used = false;

  constructor(walletId: string, why: Why, stillOpen: () => boolean) {
    this.#walletId = walletId;
    this.#why = why;
    this.#stillOpen = stillOpen;
  }

  /** @throws Error when it was used before, waited over a minute, is for another wallet or reason, or the wallet was closed since. */
  use(why: Why, walletId: string): void {
    const isFresh = Math.abs(Date.now() - this.#at) <= SERVES_FOR_MS;
    const holds = !this.#used && isFresh && this.#why === why && this.#walletId === walletId && this.#stillOpen();
    this.#used = true;
    if (!holds) throw new Error('your passkey was not used for this, so nothing was done. Try again.');
  }
}
export type Proved<Why extends AskWhy = AskWhy> = ProvedOnce<Why>;

/** Why a passkey is refused that is not the wallet's, naming the wallet it does open where that one is here too. */
function notOf(walletId: string, credentialId: string, say: ReturnType<typeof useText>): string {
  const store = walletStore();
  const held = store.wallets();
  const other = held.find(({ id }) => store.passkeysOf(id).some((p) => p.credentialId === credentialId));
  if (other === undefined) return say('gone.other-passkey');
  const called = (id: string): string =>
    walletNameOf(id) ?? say('ask.wallet.unnamed', { n: held.findIndex((wallet) => wallet.id === id) + 1 });
  return say('passkey.other-wallet', { other: called(other.id), wallet: called(walletId) });
}

/** An open wallet, and whether it is open still. */
export interface OpenNow {
  readonly walletId: string;
  readonly stillOpen: () => boolean;
}

/**
 * Asks for one of a wallet's own passkeys, and answers it as the sign-in left it, for the caller to save. Null when the person did not use it, or the wallet was closed meanwhile.
 *
 * @param say the refusals, by their name in the locale file.
 * @throws PasskeyError when the passkey used does not prove itself, and Error where this browser knows none.
 */
export async function provedAgain<Why extends AskWhy>(
  challenges: ChallengeStore,
  { walletId, stillOpen }: OpenNow,
  why: Why,
  say: ReturnType<typeof useText>
): Promise<{ readonly proved: Proved<Why>; readonly passkey: Passkey } | null> {
  const passkeys = walletStore().passkeysOf(walletId);
  // An empty list would offer every passkey for this site.
  if (passkeys.length === 0) throw new Error(say('passkey.none-known'));
  try {
    const { passkey } = await provePasskey(challenges, passkeys, (credentialId) => {
      const found = passkeys.find((p) => p.credentialId === credentialId);
      if (found === undefined) throw new Error(notOf(walletId, credentialId, say));
      return { passkey: found };
    });
    if (!stillOpen()) return null;
    return { proved: new ProvedOnce(walletId, why, stillOpen), passkey };
  } catch (cause) {
    if (cause instanceof PasskeyError && cause.code === 'cancelled') return null;
    throw cause;
  }
}
