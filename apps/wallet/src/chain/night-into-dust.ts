/** One account's NIGHT turned into a source of DUST, made in the wallet's worker. */
import type { Identity } from 'midnight-identity/keys/derivation';

import { theWalletsWorker } from './the-wallets-worker.js';
import { toldAsAFee } from './told-as-before.js';

/** How it ended, when nothing failed. `too-early`: when this NIGHT will have made its fee, or null when it never can. */
export type NightTurned =
  | { readonly name: 'turned'; readonly coins: number; readonly fee: bigint }
  | { readonly name: 'already' }
  | { readonly name: 'no-night' }
  | { readonly name: 'too-early'; readonly at: Date | null };

/**
 * Registers every NIGHT coin of an account that makes no DUST yet.
 *
 * @throws FeeRefused when nothing was sent, and MayStillLand when the network has not said how it ended.
 */
export const turnNightIntoDust = (
  identity: Identity,
  account: number,
  stillWanted: () => boolean
): Promise<NightTurned> =>
  theWalletsWorker(identity)
    .ask(
      'night-into-dust',
      { account },
      { stillWanted, questions: { leave: async () => null, 'not-left': async () => null } }
    )
    .answer.catch(toldAsAFee);
