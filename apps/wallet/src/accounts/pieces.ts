/** Where a wallet's recovery pieces are, as the person placed them. The pieces themselves are never here. */
import type { Secret } from 'midnight-identity/keys/derivation';
import type { PieceSet } from 'midnight-identity/recovery/pieces';
import { checkPlan, proveRecoverable } from 'midnight-identity/recovery/pieces';
import { type FoundRow, walletIdOf, WalletKinds } from 'midnight-identity/store';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { isFields, isNamed, isRealNumber } from './record-checks.js';

export interface PlacedPiece {
  readonly label: string;
  readonly holder: string;
  /** Null where the place can never be asked; `never` where it can be and has not been. */
  readonly lastVerified: number | 'never' | null;
}

export interface PlacedSet {
  /** How many pieces put the wallet back. Off the pieces themselves. */
  readonly threshold: number;
  readonly pieces: readonly PlacedPiece[];
  readonly rebuiltAt: number;
}

export interface SupersededSet extends PlacedSet {
  readonly supersededAt: number;
}

export interface SecuredSetup extends PlacedSet {
  /** Whether other pieces may exist that this browser was never told of. */
  readonly partial: boolean;
  /** Older sets whose pieces are still out there and still work. */
  readonly superseded: readonly SupersededSet[];
}

const row = { kind: WalletKinds.pieces };

const isVerification = (value: unknown): boolean => value === null || value === 'never' || isRealNumber(value);
const isPiece = (piece: unknown): piece is PlacedPiece =>
  isFields(piece) && isNamed(piece['label']) && isNamed(piece['holder']) && isVerification(piece['lastVerified']);

/** One set of pieces, whose threshold its own pieces can reach. */
const isSet = (set: unknown): set is PlacedSet => {
  if (!isFields(set)) return false;
  const { threshold, pieces, rebuiltAt } = set;
  return (
    Array.isArray(pieces) &&
    pieces.every(isPiece) &&
    isRealNumber(threshold) &&
    Number.isInteger(threshold) &&
    threshold >= 1 &&
    threshold <= pieces.length &&
    isRealNumber(rebuiltAt)
  );
};
const isSuperseded = (set: unknown): set is SupersededSet =>
  isSet(set) && 'supersededAt' in set && isRealNumber(set.supersededAt);

/** The plan of pieces in the rows of a wallet, or null: one that cannot be read never says that a wallet is secured. */
export function piecesIn(rows: readonly FoundRow[] | null | undefined): SecuredSetup | null {
  const kept = rows?.[0];
  if (kept?.whole !== true || !isFields(kept.value)) return null;
  const { superseded = [], partial } = kept.value;
  const set: unknown = kept.value;
  if (!isSet(set) || !Array.isArray(superseded) || !superseded.every(isSuperseded)) return null;
  const { threshold, pieces, rebuiltAt } = set;
  try {
    checkPlan(
      pieces.map(({ label, holder }) => ({ label, holder })),
      threshold
    );
  } catch {
    return null; // a plan that could not have been made is no proof of anything
  }
  return { threshold, pieces, rebuiltAt, superseded, partial: partial === true };
}

/** Where a wallet's pieces are, open or locked, or null. */
export const piecesOf = (walletId: string): SecuredSetup | null => piecesIn(walletStore().of(walletId).drawn(row.kind));

/**
 * The row that says where a wallet's pieces are, once they have rebuilt it here.
 *
 * @throws when the pieces do not rebuild this wallet, or a holder has no word on when it was last asked.
 */
export async function placedAs(
  secret: Secret,
  set: PieceSet,
  verification: Readonly<Record<string, number | 'never' | null>>,
  { partial = false }: { readonly partial?: boolean } = {}
) {
  const pieces = set.pieces.map(({ placement: { label, holder } }) => {
    const lastVerified = verification[holder];
    if (lastVerified === undefined)
      throw new Error(
        `Nothing says whether "${holder}" can be asked for its piece, so the pieces were not written down.`
      );
    return { label, holder, lastVerified };
  });
  await proveRecoverable(secret, set);
  const value: SecuredSetup = { threshold: set.threshold, pieces, rebuiltAt: Date.now(), partial, superseded: [] };
  return { ...row, value };
}

/** Writes that down; an older set stays listed, since it still works. @throws as `placedAs`, or when nothing could be saved. */
export async function placePieces(...placed: Parameters<typeof placedAs>): Promise<void> {
  const coming = await placedAs(...placed);
  await walletStore()
    .of(walletIdOf(placed[0]))
    .change([row], ([found]) => ({
      put: [{ ...row, value: row.kind.meet(piecesIn(found), coming.value) }],
      answer: undefined
    }));
}
