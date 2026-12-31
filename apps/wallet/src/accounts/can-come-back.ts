/** Whether a person could get a wallet back in an empty browser. Every notice, tick and warning about it reads this. */
import { enoughLeft, type FoundRow, isFields } from 'midnight-identity/store';

import { useDrawn } from './drawn.js';
import { piecesIn, type SecuredSetup } from './pieces.js';
import { isRealNumber } from './record-checks.js';
import { beganAs } from './wallets-held.js';

/** What this browser knows of the ways back. All of it is kept in the clear, so a locked wallet can be asked too. */
export interface WaysBack {
  /** When the person last showed that they have the words. */
  readonly words: number | null;
  /** Where the pieces are, also when too many of them are lost. */
  readonly pieces: SecuredSetup | null;
  /** When pieces brought the wallet here. */
  readonly piecesUsed: number | null;
  /** Whether another device sent it, which may know of a way back that this browser was not told of. */
  readonly paired: boolean;
}

/** The day a mark was made, or null: one that cannot be read says nothing. */
function dayIn(rows: readonly FoundRow[] | null): number | null {
  const kept = rows?.[0];
  return kept?.whole === true && isFields(kept.value) && isRealNumber(kept.value['at']) ? kept.value['at'] : null;
}

/** The ways back that these rows of a wallet say. */
export const waysIn = (
  walletId: string,
  words: readonly FoundRow[] | null,
  pieces: readonly FoundRow[] | null,
  used: readonly FoundRow[] | null
): WaysBack => ({
  words: dayIn(words),
  pieces: piecesIn(pieces),
  piecesUsed: dayIn(used),
  paired: beganAs(walletId, 'paired') !== null
});

/** The ways back of a wallet kept here, open or locked, for a screen, which is drawn again when one is won or lost, here or in another tab. */
export const useWaysBack = (walletId: string): WaysBack =>
  waysIn(walletId, useDrawn(walletId, 'words'), useDrawn(walletId, 'pieces'), useDrawn(walletId, 'piecesUsed'));

/**
 * Whether the wallet comes back without this browser. A passkey copied to a cloud never counts, since it opens this browser's
 * copy alone, and neither does another device, which nothing here can ask whether it still has the wallet.
 */
export function canComeBack({ words, pieces, piecesUsed, paired }: WaysBack): 'yes' | 'no' | 'not-known' {
  // The plan says which pieces are left; the day alone counts only where there is no plan.
  if (words !== null || enoughLeft(pieces) || (pieces === null && piecesUsed !== null)) return 'yes';
  return paired ? 'not-known' : 'no';
}
