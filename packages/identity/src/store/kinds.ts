/** What a kind of record says of itself, and the kinds the wallet itself keeps. */

/** Every kind says all five, so one that leaves its end open does not compile. */
export interface Kind {
  /** Part of every row's key: renaming a kind loses its rows. A product's own kinds begin with its name and a slash. */
  readonly name: string;
  /**
   * What its rows are written as. Raised only when an older wallet must not write over them; an older row is still handed to
   * whoever reads it, so what was added since is read there as absent.
   */
  readonly version: number;
  /** `clear` is readable by anybody holding the device: never a secret, an amount or a payee. */
  readonly kept: 'clear' | 'sealed' | 'sealed-by-its-owner';
  /** Whether it is held in memory for screens to read as they draw. */
  readonly drawn: boolean;
  /** What a forget does: removes its rows, keeps each until the day it carries, or keeps them until the wallet is back. */
  readonly atForget: 'goes' | 'until-its-day' | 'stays';
  /** The value to keep when a row arrives where one is; left out, what is here stays. */
  readonly meet?: (here: unknown, coming: unknown) => unknown;
}

type Fields = Readonly<Record<string, unknown>>;
const isFields = (x: unknown): x is Fields => typeof x === 'object' && x !== null && !Array.isArray(x);

const countOf = (mark: unknown): number =>
  isFields(mark) && typeof mark.counter === 'number' && Number.isSafeInteger(mark.counter) ? mark.counter : -1;

/** The newer of two marks of one person's saved keys; that a copy was sealed under the newer key is never taken back. */
function higherMark(here: unknown, coming: unknown): unknown {
  const newer = countOf(coming) > countOf(here) ? coming : here;
  const other = newer === here ? coming : here;
  if (!isFields(newer) || !isFields(other) || other.under !== 2 || newer.under === 2) return newer;
  return countOf(newer) > countOf(other) || newer.digest === other.digest ? { ...newer, under: 2 } : newer;
}

interface Pieces extends Fields {
  readonly rebuiltAt: number;
  readonly pieces: readonly Fields[];
}
const isPieces = (x: unknown): x is Pieces =>
  isFields(x) && typeof x.rebuiltAt === 'number' && Array.isArray(x.pieces) && x.pieces.every(isFields);

const holdersOf = (plan: Pieces): string => JSON.stringify(plan.pieces.map((p) => String(p.holder)).sort());
const lastSeen = (piece: Fields | undefined): number =>
  typeof piece?.lastVerified === 'number' ? piece.lastVerified : -1;
const olderSets = (plan: Pieces): readonly unknown[] => (Array.isArray(plan.superseded) ? plan.superseded : []);

/** Two plans of pieces become one: the set cut later is in force, and every other set is kept as one that still works. */
function piecesTogether(here: unknown, coming: unknown): unknown {
  if (!isPieces(coming)) return here;
  if (!isPieces(here)) return coming;
  const [inForce, other] = coming.rebuiltAt > here.rebuiltAt ? [coming, here] : [here, coming];
  const same = here.rebuiltAt === coming.rebuiltAt && holdersOf(here) === holdersOf(coming);
  const { threshold, pieces, rebuiltAt } = other;
  const replaced = { threshold, pieces, rebuiltAt, supersededAt: inForce.rebuiltAt };
  const older = new Map<string, unknown>();
  for (const set of [...olderSets(inForce), ...olderSets(other), ...(same ? [] : [replaced])]) {
    const key = isPieces(set) ? `${set.rebuiltAt} ${holdersOf(set)}` : JSON.stringify(set);
    if (!older.has(key)) older.set(key, set);
  }
  return {
    ...inForce,
    pieces: !same
      ? inForce.pieces
      : inForce.pieces.map((piece) => {
          const there = other.pieces.find((p) => p.holder === piece.holder);
          return lastSeen(there) > lastSeen(piece) ? { ...piece, lastVerified: there?.lastVerified } : piece;
        }),
    superseded: [...older.values()]
  };
}

/** The wallet's own kinds. One is never taken out while a browser may still hold a row of it. */
export const WalletKinds = {
  /** What the person calls the wallet and its subwallets, and which was used last. */
  names: { name: 'names', version: 1, kept: 'clear', drawn: true, atForget: 'goes' },
  /** What moves at each sign-in of a passkey: its counter, that it has signed, and whether a copy of it exists. */
  passkeyUse: { name: 'passkey-use', version: 1, kept: 'clear', drawn: true, atForget: 'goes' },
  /** Where the pieces are. */
  pieces: { name: 'pieces', version: 1, kept: 'clear', drawn: true, atForget: 'goes', meet: piecesTogether },
  /** The terms this browser's person has seen. */
  terms: { name: 'terms', version: 1, kept: 'clear', drawn: true, atForget: 'goes' },
  /** Which wallet last answered a page's sign-in. */
  signedInTo: { name: 'signed-in-to', version: 1, kept: 'clear', drawn: true, atForget: 'goes' },
  /** Which wallet the person picked for a page. */
  pickedFor: { name: 'picked-for', version: 1, kept: 'clear', drawn: true, atForget: 'goes' },
  /** The wallet that was open last. */
  openLast: { name: 'open-last', version: 1, kept: 'clear', drawn: true, atForget: 'goes' },
  /** The person's own details. */
  profile: { name: 'profile', version: 1, kept: 'sealed', drawn: false, atForget: 'goes' },
  /** Payments on their way. */
  sends: { name: 'sends', version: 2, kept: 'sealed', drawn: true, atForget: 'until-its-day' },
  /** The newest copy of a person's saved keys this wallet has seen. */
  marks: { name: 'marks', version: 1, kept: 'sealed', drawn: true, atForget: 'goes', meet: higherMark }
} as const satisfies Record<string, Kind>;
