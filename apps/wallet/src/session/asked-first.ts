// What leaves a wallet with the means to be it: done here alone, and only with the passkey asked for it.
import type { PendingOffer, PieceSet, Placement, Secret } from 'midnight-identity';
import { sealKeys, splitSecret, wordsFromSecret } from 'midnight-identity';
import { walletIdOf } from 'midnight-identity/store';

import type { Proved } from './proved.js';

/** Cuts a wallet into its recovery pieces. */
export async function piecesOfTheWallet(
  proved: Proved<'make-pieces'>,
  secret: Secret,
  placements: readonly Placement[],
  threshold: number
): Promise<PieceSet> {
  proved.use('make-pieces', walletIdOf(secret));
  return splitSecret(secret, placements, threshold);
}

/** Spells a wallet's 24 words. They are for the eyes of the person who proved it and for nothing that keeps them. */
export function wordsOfTheWallet(proved: Proved<'show-words'>, secret: Secret): readonly string[] {
  proved.use('show-words', walletIdOf(secret));
  return wordsFromSecret(secret);
}

/** Seals a wallet for the device whose numbers the person compared. */
export function walletSealedFor(proved: Proved<'add-device'>, offer: PendingOffer, secret: Secret): string {
  proved.use('add-device', walletIdOf(secret));
  return sealKeys(offer, secret, Date.now()).sealed;
}
