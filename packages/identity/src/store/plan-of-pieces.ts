/**
 * Where a wallet's recovery pieces are, as a row keeps it: whether the row can be read, how two such rows are joined,
 * and which set of pieces is in force.
 */
import { whyNotAPlan } from '../recovery/pieces.js';
import { isFields, isNamed, isRealNumber } from '../value-checks.js';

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

const isVerification = (value: unknown): boolean => value === null || value === 'never' || isRealNumber(value);
const isMark = (mark: unknown): boolean =>
  mark === undefined || (isFields(mark) && typeof mark.lost === 'boolean' && isRealNumber(mark.at));
const isPiece = (piece: unknown): piece is PlacedPiece =>
  isFields(piece) &&
  isNamed(piece.label) &&
  isNamed(piece.holder) &&
  isVerification(piece.lastVerified) &&
  (piece.which === undefined || isRealNumber(piece.which)) &&
  isMark(piece.mark);

/** One set of pieces, whose threshold its own pieces can reach. */
const isSet = (set: unknown): set is OneSet => {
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
/** Whether a set could have been made: one that could not is no proof of anything. */
const couldBeCut = (set: unknown): boolean => isSet(set) && whyNotAPlan(set.pieces, set.threshold) === null;

const isSuperseded = (set: unknown): set is SupersededSet =>
  isSet(set) && 'supersededAt' in set && isRealNumber(set.supersededAt);

/** A plan of pieces as a row keeps it, or null: one that cannot be read never says that a wallet is secured. */
export function planIn(value: unknown): SecuredSetup | null {
  if (!isFields(value)) return null;
  const { superseded = [], partial } = value;
  const set: unknown = value;
  if (!isSet(set) || !Array.isArray(superseded) || !superseded.every(isSuperseded)) return null;
  const { setId, threshold, pieces, rebuiltAt } = set;
  if (!couldBeCut(set)) return null;
  return { ...(setId !== undefined && { setId }), threshold, pieces, rebuiltAt, superseded, partial: partial === true };
}

/** A set as a plan holds it: either the one in force, with its older sets not read yet, or one of those older sets. */
type OneSet = PlacedSet & Partial<Pick<SupersededSet, 'supersededAt' | 'partial'>> & { readonly superseded?: unknown };

const holdersOf = (plan: OneSet): string => JSON.stringify(plan.pieces.map(({ holder }) => holder).sort());
const lastSeen = ({ lastVerified }: PlacedPiece): number => (typeof lastVerified === 'number' ? lastVerified : -1);
const markedAt = ({ mark }: PlacedPiece): number => mark?.at ?? -1;

/** Whether a person said that a piece is lost and it has not been seen since. */
export const pieceIsLost = (piece: PlacedPiece): boolean =>
  piece.mark?.lost === true && markedAt(piece) >= lastSeen(piece);

/**
 * Whether two are the same set: by the id each carries of its cut or, in plans kept before sets had one, by their day
 * and their places.
 */
const isOneSet = (a: OneSet, b: OneSet): boolean =>
  typeof a.setId === 'string' && typeof b.setId === 'string'
    ? a.setId === b.setId
    : a.setId === b.setId && a.rebuiltAt === b.rebuiltAt && holdersOf(a) === holdersOf(b);

/** The name of a place, told from those that other pieces of the set have already. */
function newName(holder: string, taken: readonly string[]): string {
  const known = new Set(taken.map((name) => name.trim().toLowerCase()));
  let name = holder;
  for (let n = 2; known.has(name.trim().toLowerCase()); n += 1) name = `${holder} (${n})`;
  return name;
}

/** One set out of two that name pieces of it: each piece once, with the names of the fuller one and the later of its marks. */
function joined(a: OneSet, b: OneSet): OneSet {
  const [base, other] = a.partial === true && b.partial !== true ? [b, a] : [a, b];
  const isOne = (p: PlacedPiece, q: PlacedPiece): boolean =>
    p.which === undefined || q.which === undefined ? p.holder === q.holder : p.which === q.which;
  const pieces = base.pieces.map((piece) => {
    const there = other.pieces.find((p) => isOne(piece, p));
    if (there === undefined) return piece;
    return {
      ...piece,
      ...(lastSeen(there) > lastSeen(piece) && { lastVerified: there.lastVerified }),
      ...(markedAt(there) > markedAt(piece) && { mark: there.mark })
    };
  });
  for (const piece of other.pieces) {
    if (pieces.some((p) => isOne(p, piece))) continue;
    const name = newName(
      piece.holder,
      pieces.map((p) => p.holder)
    );
    pieces.push(name === piece.holder ? piece : { ...piece, holder: name, label: name });
  }
  const { partial: _, ...rest } = base;
  return {
    ...rest,
    pieces,
    rebuiltAt: Math.max(a.rebuiltAt, b.rebuiltAt),
    ...(base.partial !== undefined && { partial: base.partial === true && other.partial === true })
  };
}

const olderSets = (plan: object): readonly unknown[] =>
  'superseded' in plan && Array.isArray(plan.superseded) ? plan.superseded : [];
/** How many pieces of a set are not lost, as far as the person has said. */
export const piecesLeft = ({ pieces }: Pick<PlacedSet, 'pieces'>): number =>
  pieces.filter((piece) => !pieceIsLost(piece)).length;
/** Whether a set can still rebuild the wallet. */
export const enoughLeft = (set: Pick<PlacedSet, 'pieces' | 'threshold'> | null): boolean =>
  set !== null && piecesLeft(set) >= set.threshold;

/**
 * Which set is in force: the latest of those that name their cut and have enough pieces left, a complete one before a
 * partial one. If there is none, the latest of all.
 */
function pickOf(sets: readonly OneSet[]): OneSet | undefined {
  const latest = (among: readonly OneSet[]): OneSet | undefined =>
    among.reduce<OneSet | undefined>((best, set) => (best && best.rebuiltAt >= set.rebuiltAt ? best : set), undefined);
  const serve = sets.filter((set) => set.setId !== undefined && enoughLeft(set));
  return latest(serve.filter((set) => set.partial !== true)) ?? latest(serve) ?? latest(sets);
}

/**
 * Puts the right set in force and keeps every other as one that still works. Only this function decides it: joining two
 * plans, marking a piece lost and using pieces up all come through here.
 */
export function setInForce(plan: object, at: number): object {
  const whole: object = { ...plan };
  if (!isSet(whole)) return plan;
  const { superseded: _, ...first } = whole;
  const older = olderSets(whole);
  const picked = pickOf([first, ...older.filter((set) => couldBeCut(set))].filter(isSet));
  if (picked === undefined || picked === first) return plan;
  const { supersededAt: _at, ...takes } = picked;
  return { ...takes, superseded: [...older.filter((set) => set !== picked), { ...first, supersededAt: at }] };
}

/** Two plans of pieces become one: each set once, with all that either knew of it. */
export function piecesTogether(here: unknown, coming: unknown): unknown {
  if (!isSet(coming) || planIn(coming) === null) return here;
  if (!isSet(here)) return coming;
  const at = Math.max(here.rebuiltAt, coming.rebuiltAt);
  const { superseded: _, ...arrived } = coming;
  const { superseded: _here, ...ours } = here;
  // A set that no cut makes is never the one in force, but what it names stays named.
  const serves = couldBeCut(here);
  let kept: OneSet = serves ? here : coming;
  const older: OneSet[] = [];
  const oursLast = serves ? [] : [ours];
  for (const set of [...olderSets(here).filter(isSuperseded), ...oursLast, ...olderSets(coming), arrived]) {
    if (!isSet(set)) continue;
    const n = older.findIndex((there) => isOneSet(there, set));
    const there = older[n];
    if (isOneSet(kept, set)) kept = joined(kept, set);
    else if (there !== undefined) older[n] = joined(there, set);
    else older.push({ supersededAt: at, ...set });
  }
  const met = setInForce({ ...kept, superseded: older }, at);
  return planIn(met) === null ? here : met;
}
