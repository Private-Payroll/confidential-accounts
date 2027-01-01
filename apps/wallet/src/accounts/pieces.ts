/** Where a wallet's recovery pieces are, as the person placed them. The pieces themselves are never here. */
import type { Secret } from 'midnight-identity/keys/derivation';
import type { PieceSet } from 'midnight-identity/recovery/pieces';
import { proveRecoverable, readPieceHeader } from 'midnight-identity/recovery/pieces';
import {
  type FoundRow,
  type PlacedPiece,
  type PlacedSet,
  planIn,
  type SecuredSetup,
  setInForce,
  walletIdOf,
  WalletKinds
} from 'midnight-identity/store';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { isFields } from './record-checks.js';

const row = { kind: WalletKinds.pieces };

/** The plan of pieces in the rows of a wallet, or null. */
export const piecesIn = (rows: readonly FoundRow[] | null | undefined): SecuredSetup | null =>
  rows?.[0]?.whole === true ? planIn(rows[0].value) : null;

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

const isThatSet = (a: PlacedSet, b: PlacedSet): boolean => a.setId === b.setId && a.rebuiltAt === b.rebuiltAt;

/**
 * Notes that a piece is lost, or was found; another set may then be the one in force.
 *
 * @param of the set it is of, for one that was put away; left out, the set in force.
 * @throws when nothing could be saved.
 */
export async function markPiece(walletId: string, piece: PlacedPiece, lost: boolean, of?: PlacedSet): Promise<void> {
  const isIt = ({ which, holder }: PlacedPiece): boolean =>
    piece.which === undefined ? holder === piece.holder : which === piece.which;
  const inPlan = (plan: SecuredSetup): SecuredSetup => {
    if (of === undefined) return marked(plan, isIt, lost);
    const inSet = <T extends PlacedSet>(set: T): T => (isThatSet(set, of) ? marked(set, isIt, lost) : set);
    return { ...inSet(plan), superseded: plan.superseded.map((set) => inSet(set)) };
  };
  await walletStore()
    .of(walletId)
    .change([row], ([found]) => {
      const plan = piecesIn(found);
      return {
        put: plan === null ? [] : [{ ...row, value: setInForce(inPlan(plan), Date.now()) }],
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
