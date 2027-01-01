import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { combine, split } from 'shamir-secret-sharing';

import type { Secret } from '../keys/derivation.js';
import { SECRET_BYTES } from '../keys/derivation.js';

/**
 * Cuts the wallet's 32-byte secret into pieces and puts it back; the splitting is an audited library's. The
 * secret is cut and not the seed made from it, so whoever recovers can be shown their words again.
 */

/** The most pieces the library will cut. The scheme's own limit is 255. */
export const MAX_PIECES = 16;

const toHex = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

/**
 * What a piece begins with: its version, how many are needed, which secret, and which cut. Given too few pieces,
 * or pieces of two sets, the splitting answers bytes that look right and are not the secret.
 */
const PIECE_VERSION = 1;
const FINGERPRINT_BYTES = 8;
/** A random id for each cut, since two cuts of one secret carry the same fingerprint and do not combine. */
const SET_ID_BYTES = 4;
const PIECE_HEADER = 2 + FINGERPRINT_BYTES + SET_ID_BYTES;

/**
 * Eight bytes that say which secret this is, to check a rebuilt one against. One way: they give nothing of it
 * away.
 */
export function fingerprintOf(secret: Secret): Uint8Array {
  return hkdf(
    sha256,
    secret,
    undefined,
    new TextEncoder().encode(`midnight-identity/piece-fingerprint/v${PIECE_VERSION}`),
    FINGERPRINT_BYTES
  );
}

export type RecoveryFailure =
  | 'secret-wrong-length'
  | 'threshold-of-one'
  | 'threshold-above-count'
  | 'too-few-pieces'
  | 'too-many-pieces'
  | 'holders-collide'
  | 'not-enough-pieces'
  | 'pieces-do-not-fit'
  | 'pieces-from-different-sets'
  | 'wrong-number-of-pieces'
  | 'not-a-piece'
  | 'wrong-secret';

export class RecoveryError extends Error {
  readonly code: RecoveryFailure;
  constructor(code: RecoveryFailure, message: string) {
    super(message);
    this.name = 'RecoveryError';
    this.code = code;
  }
}

/**
 * Where a piece goes: a home, where the bytes are kept, and apart from it a lock, what has to be there to open
 * them.
 */
export interface Placement {
  /** Shown to the person. "Your Google account", "Printed", "My other laptop". */
  readonly label: string;
  /** Who controls this place in the end. Two places that answer the same are one place, whatever their labels say. */
  readonly holder: string;
  /** True when this is the machine the set is being created on. */
  readonly isThisDevice?: boolean;
}

export interface Piece {
  readonly placement: Placement;
  /** The bytes to store. Meaningless on its own: that is the whole point. */
  readonly bytes: Uint8Array;
}

export interface PieceSet {
  readonly threshold: number;
  /** Which secret these are for. Hex. Carried on every piece as well. */
  readonly fingerprint: string;
  /** Which CUT these are from, random per split, so a re-cut set is a new one. */
  readonly setId: string;
  readonly pieces: readonly Piece[];
}

/**
 * Cuts a secret into pieces, `threshold` of which put it back. Every rule is held here, whatever screen calls it.
 * @throws RecoveryError
 */
export async function splitSecret(
  secret: Secret,
  placements: readonly Placement[],
  threshold: number
): Promise<PieceSet> {
  if (secret?.length !== SECRET_BYTES) {
    throw new RecoveryError(
      'secret-wrong-length',
      `a secret is ${SECRET_BYTES} bytes; got ${secret?.length ?? 'nothing'}. ` +
        'This is the entropy, not the 64-byte seed.'
    );
  }
  checkPlan(placements, threshold);

  const shares = await split(secret, placements.length, threshold);
  const fingerprint = fingerprintOf(secret);
  const setId = crypto.getRandomValues(new Uint8Array(SET_ID_BYTES));

  const set = Object.freeze({
    threshold,
    fingerprint: toHex(fingerprint),
    setId: toHex(setId),
    pieces: Object.freeze(
      shares.map((share, i) => {
        const placement = placements[i];
        if (placement === undefined) throw new Error('a piece has no place to go to.');
        return Object.freeze({ placement, bytes: wrap(share, threshold, fingerprint, setId) });
      })
    )
  });

  /* Proved before it is handed over, so a fault in the splitting shows on the day of the cut and not of the
   * recovery. */
  await proveRecoverable(secret, set);
  return set;
}

function wrap(share: Uint8Array, threshold: number, fingerprint: Uint8Array, setId: Uint8Array): Uint8Array {
  const out = new Uint8Array(PIECE_HEADER + share.length);
  out[0] = PIECE_VERSION;
  out[1] = threshold;
  out.set(fingerprint, 2);
  out.set(setId, 2 + FINGERPRINT_BYTES);
  out.set(share, PIECE_HEADER);
  return out;
}

interface Unwrapped {
  readonly threshold: number;
  readonly fingerprint: string;
  readonly setId: string;
  readonly share: Uint8Array;
}

function unwrap(piece: Uint8Array): Unwrapped {
  if (!piece || piece.length <= PIECE_HEADER) {
    throw new RecoveryError(
      'not-a-piece',
      `a recovery piece is more than ${PIECE_HEADER} bytes; this one is ${piece?.length ?? 0}.`
    );
  }
  if (piece[0] !== PIECE_VERSION) {
    throw new RecoveryError(
      'not-a-piece',
      `this piece is format ${piece[0]} and this library reads format ${PIECE_VERSION}.`
    );
  }
  const threshold = piece[1] ?? 0;
  if (threshold < 2 || threshold > MAX_PIECES) {
    throw new RecoveryError(
      'not-a-piece',
      `this piece says ${threshold} pieces are needed, which is not a threshold this ` + 'library ever writes.'
    );
  }
  return {
    threshold,
    fingerprint: toHex(piece.slice(2, 2 + FINGERPRINT_BYTES)),
    setId: toHex(piece.slice(2 + FINGERPRINT_BYTES, PIECE_HEADER)),
    share: piece.slice(PIECE_HEADER)
  };
}

/** What a piece's header says about the set it belongs to. Nothing secret:
 * the header is cleartext by design. */
export interface PieceHeader {
  /** How many pieces of this set put the account back. */
  readonly threshold: number;
  /** Which secret, as hex: `fingerprintOf` the secret it was cut from. */
  readonly fingerprint: string;
  /** Which CUT, as hex: random per split, so a re-cut set is a new one. */
  readonly setId: string;
  /** Which piece of its cut it is: the place its share was cut at, which the splitting library puts last. */
  readonly which: number;
}

/**
 * Reads a piece's header, as `combinePieces` does, so a screen in front of it takes nothing that it would refuse.
 * @throws RecoveryError
 */
export function readPieceHeader(piece: Uint8Array): PieceHeader {
  const { threshold, fingerprint, setId, share } = unwrap(piece);
  return { threshold, fingerprint, setId, which: share.at(-1) ?? 0 };
}

/** Why pieces in these places would be no plan to recover by, or null. */
export function whyNotAPlan(placements: readonly Placement[], threshold: number): RecoveryError | null {
  if (placements.length < 2) {
    return new RecoveryError(
      'too-few-pieces',
      'a recovery set needs at least two pieces. One piece that opens everything ' + 'is not a threshold, it is a copy.'
    );
  }
  if (placements.length > MAX_PIECES) {
    return new RecoveryError(
      'too-many-pieces',
      `at most ${MAX_PIECES} pieces. More places to keep track of is not more safety.`
    );
  }
  if (threshold < 2) {
    return new RecoveryError(
      'threshold-of-one',
      'a threshold of one is refused. That is not a threshold, it is copies: ' +
        'whoever holds any single piece holds the whole account.'
    );
  }
  if (threshold > placements.length) {
    return new RecoveryError(
      'threshold-above-count',
      `${threshold} pieces cannot be required out of ${placements.length}. ` + 'That set can never be recovered.'
    );
  }

  /* Pieces behind one holder are one piece, and different labels hide it from the person. */
  const seen = new Map<string, string>();
  for (const placement of placements) {
    const holder = placement.holder.trim().toLowerCase();
    if (!holder) {
      return new RecoveryError('holders-collide', `"${placement.label}" does not say who controls it.`);
    }
    const already = seen.get(holder);
    if (already !== undefined) {
      return new RecoveryError(
        'holders-collide',
        `"${placement.label}" and "${already}" are both behind ${placement.holder}. ` +
          'Two pieces in one place are one piece: whoever opens it opens both.'
      );
    }
    seen.set(holder, placement.label);
  }
  return null;
}

/**
 * Holds a plan to the rules before anything is cut, so a screen can ask first.
 * @throws RecoveryError
 */
export function checkPlan(placements: readonly Placement[], threshold: number): void {
  const why = whyNotAPlan(placements, threshold);
  if (why !== null) throw why;
}

/** What a set is fine to be, and what somebody has to be told about it first. */
export interface Warning {
  readonly kind: 'no-margin' | 'host-holds-a-necessary-piece';
  readonly says: string;
}

/**
 * Whether every piece is needed. It is allowed, as the person's own choice; no default offers it, and the screen
 * warns.
 */
export const hasNoMargin = (count: number, threshold: number): boolean => threshold === count;

/**
 * What the person is told of a plan before it is cut. `hostHolder` is a host that keeps one of the pieces: when
 * every piece is needed, the account would depend on it.
 */
export function warningsFor(
  placements: readonly Placement[],
  threshold: number,
  hostHolder?: string
): readonly Warning[] {
  const out: Warning[] = [];
  if (hasNoMargin(placements.length, threshold)) {
    out.push({
      kind: 'no-margin',
      says:
        `All ${threshold} pieces will be needed. Lose any one of them (a ` +
        'wiped device, a lost print, an account you cannot get back into) and ' +
        'this account is gone. Most people want at least one to spare.'
    });
  }
  if (hostHolder) {
    const holder = hostHolder.trim().toLowerCase();
    const hostHas = placements.some((p) => p.holder.trim().toLowerCase() === holder);
    if (hostHas && hasNoMargin(placements.length, threshold)) {
      out.push({
        kind: 'host-holds-a-necessary-piece',
        says:
          'One of these pieces is held for you, and every piece is needed, so ' +
          'getting this account back would depend on us. That is exactly what this ' +
          'design exists to avoid. Add one more place you control.'
      });
    }
  }
  return Object.freeze(out);
}

/**
 * The plan for somebody who does not want to think of one: any two of three. It never counts the device it is
 * made on, which is the likeliest to be lost.
 */
export function suggestDefault(available: readonly Placement[]): {
  readonly placements: readonly Placement[];
  readonly threshold: number;
} {
  const loadBearing = available.filter((p) => !p.isThisDevice);
  if (loadBearing.length < 3) {
    throw new RecoveryError(
      'too-few-pieces',
      'a suggested set needs three places that are not this device. ' +
        'The machine somebody is standing on is the one most likely to be the reason ' +
        'they are recovering, so it is never one of the load-bearing pieces.'
    );
  }
  return { placements: Object.freeze(loadBearing.slice(0, 3)), threshold: 2 };
}

/**
 * Puts the secret back from enough pieces of one set, checked against the fingerprint each carries.
 * @throws RecoveryError
 */
export async function combinePieces(pieces: readonly Uint8Array[]): Promise<Secret> {
  if (pieces.length < 2) {
    throw new RecoveryError(
      'not-enough-pieces',
      `putting a secret back needs at least two pieces; ${pieces.length} were offered.`
    );
  }

  /* A header can be forged, so the number of pieces is capped here too: every combination of them is tried below. */
  if (pieces.length > MAX_PIECES) {
    throw new RecoveryError(
      'too-many-pieces',
      `at most ${MAX_PIECES} pieces can be offered at once; ${pieces.length} were. ` +
        'A set this library cut never has more.'
    );
  }

  const unwrapped = pieces.map(unwrap);

  /* Anybody who cut their pieces twice has an older set too. Mixed, the two make bytes that are nobody's secret. */
  const fingerprint = unwrapped[0]!.fingerprint;
  const setId = unwrapped[0]!.setId;
  if (unwrapped.some((p) => p.fingerprint !== fingerprint || p.setId !== setId)) {
    throw new RecoveryError(
      'pieces-from-different-sets',
      'these pieces are not all from the same set. Mixing an old set with a current ' +
        'one produces an answer rather than an error, so it is refused here, and ' +
        'that includes two sets cut from the SAME account, which is the ordinary way ' +
        'somebody ends up with both.'
    );
  }

  /* The pieces say how many are needed. With too few, the splitting answers a wrong secret in silence. */
  const threshold = unwrapped[0]!.threshold;
  if (unwrapped.some((p) => p.threshold !== threshold)) {
    throw new RecoveryError('pieces-from-different-sets', 'these pieces disagree about how many are needed.');
  }
  if (unwrapped.length < threshold) {
    throw new RecoveryError(
      'not-enough-pieces',
      `this set needs ${threshold} pieces and ${unwrapped.length} were offered.`
    );
  }

  /* Every combination is tried, so one damaged piece among enough good ones never costs the account. `MAX_PIECES`
   * bounds how many there are. */
  for (const subset of combinations(
    unwrapped.map((p) => p.share),
    threshold
  )) {
    let candidate: Uint8Array;
    try {
      candidate = await combine(subset);
    } catch {
      continue;
    }
    if (candidate.length === SECRET_BYTES && toHex(fingerprintOf(candidate)) === fingerprint) {
      return candidate;
    }
  }

  throw new RecoveryError(
    'wrong-secret',
    `no ${threshold} of these ${unwrapped.length} pieces rebuild the account they say ` +
      'they belong to. Nothing has been opened. At least one of them has been altered ' +
      'where it was stored, or is from an older set.'
  );
}

/**
 * Proves a set by rebuilding the secret from every smallest subset of it: a fault may show in a single combination.
 * @throws RecoveryError
 */
export async function proveRecoverable(secret: Secret, set: PieceSet): Promise<void> {
  const expected = toHex(secret);
  const bytes = set.pieces.map((p) => p.bytes);
  for (const subset of combinations(bytes, set.threshold)) {
    const rebuilt = await combinePieces(subset);
    if (toHex(rebuilt) !== expected) {
      throw new RecoveryError(
        'wrong-secret',
        'this set of pieces does not rebuild the account. It has not been saved, ' +
          'because a recovery that has never been run is not a recovery.'
      );
    }
  }
}

function* combinations<T>(items: readonly T[], take: number): Generator<T[]> {
  const chosen: T[] = [];
  function* walk(from: number): Generator<T[]> {
    if (chosen.length === take) {
      yield [...chosen];
      return;
    }
    for (const [i, item] of items.slice(from).entries()) {
      chosen.push(item);
      yield* walk(from + i + 1);
      chosen.pop();
    }
  }
  yield* walk(0);
}
