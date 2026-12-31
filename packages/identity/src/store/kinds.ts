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
const lastSeen = (piece: Fields): number => (typeof piece.lastVerified === 'number' ? piece.lastVerified : -1);
const markedAt = ({ mark }: Fields): number => (isFields(mark) && typeof mark.at === 'number' ? mark.at : -1);

/** Whether a person said that a piece is lost and it has not been seen since. */
export const pieceIsLost = (piece: object): boolean => {
  const of: Fields = { ...piece };
  return isFields(of.mark) && of.mark.lost === true && markedAt(of) >= lastSeen(of);
};

/** Whether two are one set: by the cut each says it is from; a plan kept before sets said that, by its day and its places. */
const isOneSet = (a: Pieces, b: Pieces): boolean =>
  typeof a.setId === 'string' && typeof b.setId === 'string'
    ? a.setId === b.setId
    : a.setId === b.setId && a.rebuiltAt === b.rebuiltAt && holdersOf(a) === holdersOf(b);

/** The name of a place, told from those that other pieces of the set have already. */
function newName(holder: string, taken: ReadonlySet<string>): string {
  let name = holder;
  for (let n = 2; taken.has(name); n += 1) name = `${holder} (${n})`;
  return name;
}

/** One set out of two that name pieces of it: each piece once, with the names of the fuller one and the later of its marks. */
function joined(a: Pieces, b: Pieces): Pieces {
  const [base, other] = a.partial === true && b.partial !== true ? [b, a] : [a, b];
  const isOne = (p: Fields, q: Fields): boolean =>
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
    const holder = String(piece.holder);
    const name = newName(holder, new Set(pieces.map((p) => String(p.holder))));
    pieces.push(name === holder ? piece : { ...piece, holder: name, label: name });
  }
  const { partial: _, ...rest } = base;
  return {
    ...rest,
    pieces,
    rebuiltAt: Math.max(a.rebuiltAt, b.rebuiltAt),
    ...(base.partial !== undefined && { partial: base.partial === true && other.partial === true })
  };
}

const olderSets = (plan: Pieces): readonly unknown[] => (Array.isArray(plan.superseded) ? plan.superseded : []);
/** How many pieces of a set are not lost, as far as the person has said. */
export const piecesLeft = ({ pieces }: { readonly pieces: readonly object[] }): number =>
  pieces.filter((piece) => !pieceIsLost(piece)).length;
/** Whether a set can still rebuild the wallet. */
export const enoughLeft = (set: { readonly pieces: readonly object[]; readonly threshold?: unknown } | null): boolean =>
  set !== null && typeof set.threshold === 'number' && piecesLeft(set) >= set.threshold;

/** Which of the sets is in force: of those with enough left that say their cut the latest, a whole one first; else the latest. */
function pickOf(sets: readonly Pieces[]): Pieces | undefined {
  const latest = (among: readonly Pieces[]): Pieces | undefined =>
    among.reduce<Pieces | undefined>((best, set) => (best && best.rebuiltAt >= set.rebuiltAt ? best : set), undefined);
  const serve = sets.filter((set) => set.setId !== undefined && enoughLeft(set));
  return latest(serve.filter((set) => set.partial !== true)) ?? latest(serve) ?? latest(sets);
}

/**
 * A plan with the set in force that should be, whatever was learned of its sets, and every other kept as one that still works.
 * Nothing else decides it: a plan that meets another, a piece marked lost and pieces that are gone all end here.
 */
export function setInForce(plan: object, at: number): object {
  const whole: Fields = { ...plan };
  if (!isPieces(whole)) return plan;
  const { superseded: _, ...first } = whole;
  const older = olderSets(whole);
  const picked = pickOf([first, ...older.filter(isPieces)]);
  if (picked === undefined || picked === first) return plan;
  const { supersededAt: _at, ...takes } = picked;
  return { ...takes, superseded: [...older.filter((set) => set !== picked), { ...first, supersededAt: at }] };
}

/** Two plans of pieces become one: each set once, with all that either knew of it. */
function piecesTogether(here: unknown, coming: unknown): unknown {
  if (!isPieces(coming)) return here;
  if (!isPieces(here)) return coming;
  const at = Math.max(here.rebuiltAt, coming.rebuiltAt);
  const { superseded: _, ...arrived } = coming;
  let kept: Pieces = here;
  const older: unknown[] = [];
  for (const set of [...olderSets(here), ...olderSets(coming), arrived]) {
    if (!isPieces(set)) {
      if (!older.some((there) => JSON.stringify(there) === JSON.stringify(set))) older.push(set);
      continue;
    }
    const n = older.findIndex((there) => isPieces(there) && isOneSet(there, set));
    const there = older[n];
    if (isOneSet(kept, set)) kept = joined(kept, set);
    else if (isPieces(there)) older[n] = joined(there, set);
    else older.push({ supersededAt: at, ...set });
  }
  return setInForce({ ...kept, superseded: older }, at);
}

/** The wallet's own kinds. One is never taken out while a browser may still hold a row of it. */
export const WalletKinds = {
  /** What the person calls the wallet and its subwallets, and which was used last. */
  names: { name: 'names', version: 1, kept: 'clear', drawn: true, atForget: 'goes' },
  /** What moves at each sign-in of a passkey: its counter, that it has signed, and whether a copy of it exists. */
  passkeyUse: { name: 'passkey-use', version: 1, kept: 'clear', drawn: true, atForget: 'goes' },
  /** Where the pieces are. */
  pieces: { name: 'pieces', version: 1, kept: 'clear', drawn: true, atForget: 'goes', meet: piecesTogether },
  /** When the person showed that they have the wallet's words. Never a word of them. */
  words: { name: 'words', version: 1, kept: 'clear', drawn: true, atForget: 'goes' },
  /** When recovery pieces brought the wallet to this browser. */
  piecesUsed: { name: 'pieces-used', version: 1, kept: 'clear', drawn: true, atForget: 'goes' },
  /** When the person was told, where they receive, that the wallet has no way back. */
  toldNoWayBack: { name: 'told-no-way-back', version: 1, kept: 'clear', drawn: true, atForget: 'goes' },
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
