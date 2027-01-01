// A wallet on its way to another device: done here alone, and only with the passkey asked for it. Loaded with its one screen.
import type { PendingOffer, Secret } from 'midnight-identity';
import { fromBase64Url, sealKeys } from 'midnight-identity';
import { bundleOf, type FoundRow, walletIdOf, WalletKinds } from 'midnight-identity/store';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { triesIn } from '../accounts/conversions-that-came.js';
import { codesFor, MOST_CODES } from '../lib/code-run.js';
import type { Proved } from './proved.js';

/** A wallet sealed for another device. */
export interface SealedToGo {
  readonly sealed: string;
  /** Whether the person's details were too long to go with it. */
  readonly isWithoutDetails: boolean;
  /** The names of the payments that were on record as it was sealed: any other left later, and did not go. */
  readonly sendsSeen: ReadonlySet<string>;
  /** The ids of the tries of conversions that were on record before it was sealed: any other was made later, and did not go. */
  readonly triesSeen: ReadonlySet<string>;
}

/** The name of a payment's record, as `sendsSeen` has it. */
export const nameOfSend = (row: Pick<FoundRow, 'sub'>): string => row.sub.join();

/**
 * Seals a wallet with its records, as they are now. Only the person's details are ever left out for want of room, never a
 * payment or a mark. It may be sealed again for the same device while the last step lasts, with a new passkey ask.
 */
export async function walletSealedFor(
  proved: Proved<'add-device'>,
  offer: PendingOffer,
  secret: Secret
): Promise<SealedToGo> {
  const id = walletIdOf(secret);
  proved.use('add-device', id);
  const store = walletStore();
  const sealedWith = async (without?: typeof WalletKinds.profile): Promise<SealedToGo> => {
    // Read before the records are: a try made in between is told of as one that left later, and never the other way round.
    const [conversions = []] = await store.of(id).read([{ kind: WalletKinds.conversions, under: [] }]);
    const { bytes, seen } = await bundleOf(store, id, 'pairing', without === undefined ? {} : { without });
    const sends = seen.filter(({ kind }) => kind === WalletKinds.sends.name);
    return {
      sealed: sealKeys(offer, secret, bytes, Date.now()).sealed,
      isWithoutDetails: without !== undefined,
      sendsSeen: new Set(sends.map(nameOfSend)),
      triesSeen: new Set(triesIn(conversions))
    };
  };
  const whole = await sealedWith();
  if (codesFor(fromBase64Url(whole.sealed).length) <= MOST_CODES) return whole;
  const without = await sealedWith(WalletKinds.profile);
  // Not shorter, it had no details to leave, and nobody is told of any.
  return without.sealed.length < whole.sealed.length ? without : whole;
}
