/** Where a wallet's recovery pieces are, as the person placed them. The pieces themselves are never here. */
import type { Secret } from 'midnight-identity/keys/derivation';
import type { PieceSet } from 'midnight-identity/recovery/pieces';
import { checkPlan, proveRecoverable, readPieceHeader } from 'midnight-identity/recovery/pieces';
import { type FoundRow, setInForce, walletIdOf, WalletKinds } from 'midnight-identity/store';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { isFields, isNamed, isRealNumber } from './record-checks.js';

export interface PlacedPiece {
  readonly label: string;
  readonly holder: string;
  /** Null where the place can never be asked; `never` where it can be and has not been. */
  readonly lastVerified: number | 'never' | null;
  /** Which piece of its cut it is, which says nothing of what is in it; absent from a plan kept before pieces said so. */
  readonly which?: number;
  /** What the person last said of it, and when. */
  readonly mark?: { readonly lost: boolean; readonly at: number };
}

export interface PlacedSet {
  /** Which cut these are from, as each piece says; absent from a plan kept before sets said so. */
  readonly setId?: string;
  /** How many pieces put the wallet back. Off the pieces themselves. */
  readonly threshold: number;
  readonly pieces: readonly PlacedPiece[];
  readonly rebuiltAt: number;
}

export interface SupersededSet extends PlacedSet {
  readonly supersededAt: number;
  readonly partial?: boolean;
}

export interface SecuredSetup extends PlacedSet {
  /** Whether other pieces may exist that this browser was never told of. */
  readonly partial: boolean;
  /** Older sets whose pieces are still out there and still work. */
  readonly superseded: readonly SupersededSet[];
}

const row = { kind: WalletKinds.pieces };

const isVerification = (value: unknown): boolean => value === null || value === 'never' || isRealNumber(value);
const isMark = (mark: unknown): boolean =>
  mark === undefined || (isFields(mark) && typeof mark['lost'] === 'boolean' && isRealNumber(mark['at']));
const isPiece = (piece: unknown): piece is PlacedPiece =>
  isFields(piece) &&
  isNamed(piece['label']) &&
  isNamed(piece['holder']) &&
  isVerification(piece['lastVerified']) &&
  (piece['which'] === undefined || isRealNumber(piece['which'])) &&
  isMark(piece['mark']);

/** One set of pieces, whose threshold its own pieces can reach. */
const isSet = (set: unknown): set is PlacedSet => {
  if (!isFields(set)) return false;
  const { threshold, pieces, rebuiltAt, setId } = set;
  return (
    (setId === undefined || typeof setId === 'string') &&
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
  const { setId, threshold, pieces, rebuiltAt } = set;
  try {
    checkPlan(
      pieces.map(({ label, holder }) => ({ label, holder })),
      threshold
    );
  } catch {
    return null; // a plan that could not have been made is no proof of anything
  }
  return { ...(setId !== undefined && { setId }), threshold, pieces, rebuiltAt, superseded, partial: partial === true };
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
  const pieces = set.pieces.map(({ placement: { label, holder }, bytes }) => {
    const lastVerified = verification[holder];
    if (lastVerified === undefined)
      throw new Error(
        `Nothing says whether "${holder}" can be asked for its piece, so the pieces were not written down.`
      );
    return { label, holder, lastVerified, which: readPieceHeader(bytes).which };
  });
  await proveRecoverable(secret, set);
  const value: SecuredSetup = {
    setId: set.setId,
    threshold: set.threshold,
    pieces,
    rebuiltAt: Date.now(),
    partial,
    superseded: []
  };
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

const marked = <T extends PlacedSet>(set: T, isIt: (piece: PlacedPiece) => boolean, lost: boolean): T => ({
  ...set,
  pieces: set.pieces.map((piece) => (isIt(piece) ? { ...piece, mark: { lost, at: Date.now() } } : piece))
});

/** Notes that a piece of the set in force is lost, or was found; another set may then be the one in force. @throws when nothing could be saved. */
export async function markPiece(walletId: string, piece: PlacedPiece, lost: boolean): Promise<void> {
  const isIt = ({ which, holder }: PlacedPiece): boolean =>
    piece.which === undefined ? holder === piece.holder : which === piece.which;
  await walletStore()
    .of(walletId)
    .change([row], ([found]) => {
      const plan = piecesIn(found);
      return {
        put: plan === null ? [] : [{ ...row, value: setInForce(marked(plan, isIt, lost), Date.now()) }],
        answer: undefined
      };
    });
}

/** The plan with these pieces lost, whichever of its sets they are of. */
function withoutThoseUsed(plan: SecuredSetup, setId: unknown, used: readonly unknown[]): SecuredSetup {
  const gone = <T extends PlacedSet>(set: T): T =>
    set.setId === undefined || set.setId !== setId ? set : marked(set, ({ which }) => used.includes(which), true);
  return { ...gone(plan), superseded: plan.superseded.map((set) => gone(set)) };
}

/** Notes that the person no longer has the pieces that brought the wallet here. @throws when nothing could be saved. */
export async function usedPiecesAreGone(walletId: string): Promise<void> {
  const mark = { kind: WalletKinds.piecesUsed };
  await walletStore()
    .of(walletId)
    .change([mark, row], ([how, found]) => {
      const plan = piecesIn(found);
      const day: unknown = how?.[0]?.whole === true ? how[0].value : null;
      const which = isFields(day) && Array.isArray(day['which']) ? day['which'] : [];
      const setId = isFields(day) ? day['setId'] : undefined;
      return {
        drop: [mark],
        put: plan === null ? [] : [{ ...row, value: setInForce(withoutThoseUsed(plan, setId, which), Date.now()) }],
        answer: undefined
      };
    });
}
