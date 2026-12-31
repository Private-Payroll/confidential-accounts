import type { Secret } from '../keys/derivation.js';
import { combinePieces, MAX_PIECES, readPieceHeader, RecoveryError } from './pieces.js';

/**
 * A recovery that is kept and carried on, on another device too, with room for a waiting time in
 * which its owner can stop it. All of it is pure: one state goes in and a new one comes out.
 */

export type RecoveryState =
  /** Collecting pieces. Fewer than the threshold are in. */
  | 'gathering'
  /** Enough pieces, and a waiting time is running. */
  | 'waiting'
  /** Enough pieces and nothing left to wait for. */
  | 'ready'
  /** Finished. Terminal. */
  | 'completed'
  /** Stopped, by the owner or by whoever started it. Terminal. */
  | 'cancelled';

export interface OfferedPiece {
  /** Who this piece came from — the `Placement.holder` it was stored under. */
  readonly holder: string;
  readonly bytes: Uint8Array;
}

export interface RecoverySession {
  readonly id: string;
  readonly state: RecoveryState;
  /** How many distinct holders are needed. */
  readonly threshold: number;
  /**
   * The bytes of the pieces gathered so far. Enough of them are the whole secret, so a recovery at its threshold
   * must never be written where a host can read it. Nothing here can hold a host to that.
   */
  readonly gathered: readonly OfferedPiece[];
  /** How many were used. Survives completion; the bytes do not. */
  readonly usedCount: number;
  readonly startedAt: number;
  /** When the waiting time ends, or null where there is none. */
  readonly readyAt: number | null;
  /**
   * How long the waiting time is, in ms. It is kept with the recovery, so a changed setting cannot shorten one that
   * runs.
   */
  readonly waitMs: number;
  /** Why it was cancelled, if it was. Shown to whoever asks. */
  readonly cancelledBecause: string | null;
}

export interface StartOptions {
  readonly id: string;
  readonly threshold: number;
  readonly now: number;
  /** How long to wait once enough pieces are in; none when left out. */
  readonly waitMs?: number;
}

const terminal = (state: RecoveryState): boolean => state === 'completed' || state === 'cancelled';

function refuseIfOver(session: RecoverySession, doing: string): void {
  if (terminal(session.state)) {
    throw new RecoveryError(
      'not-enough-pieces',
      `this recovery is already ${session.state} and cannot be ${doing}. ` + 'Start a new one.'
    );
  }
}

export function startRecovery(options: StartOptions): RecoverySession {
  if (options.threshold < 2) {
    throw new RecoveryError(
      'threshold-of-one',
      'a recovery needs at least two pieces. One piece that opens everything is ' + 'not a threshold, it is a copy.'
    );
  }
  return Object.freeze({
    id: options.id,
    state: 'gathering' as const,
    threshold: options.threshold,
    gathered: Object.freeze([]),
    usedCount: 0,
    startedAt: options.now,
    readyAt: null,
    waitMs: Math.max(0, options.waitMs ?? 0),
    cancelledBecause: null
  });
}

/**
 * Adds a piece. Two from one holder count once and the later one stays: whoever opens that place has both.
 * @throws RecoveryError
 */
export function offerPiece(session: RecoverySession, piece: OfferedPiece, now: number): RecoverySession {
  refuseIfOver(session, 'added to');

  const holder = piece.holder.trim().toLowerCase();
  if (!holder) {
    throw new RecoveryError('holders-collide', 'a piece must say where it came from.');
  }

  /* The whole header is read, so what is no piece is refused as it is offered and never counts toward enough. */
  const header = readPieceHeader(piece.bytes);

  const kept = session.gathered.filter((p) => p.holder.trim().toLowerCase() !== holder);

  /* All of the header must agree with the pieces already in, and the refusal says what does not. A piece that
   * could never combine would otherwise count, and fail at the last press. */
  if (kept.length > 0) {
    const already = kept.length === 1 ? 'the piece already in' : `the ${kept.length} pieces already in`;
    const agreed = readPieceHeader(kept[0]!.bytes);
    if (header.fingerprint !== agreed.fingerprint) {
      throw new RecoveryError(
        'pieces-from-different-sets',
        `this piece is from a DIFFERENT ACCOUNT, not the one ${already} rebuild. ` +
          'Check you are holding the right cards, or take the others out and gather ' +
          'that account’s set instead.'
      );
    }
    if (header.setId !== agreed.setId) {
      throw new RecoveryError(
        'pieces-from-different-sets',
        `this piece is from a different cut of the same account, an older or newer ` +
          `set than ${already}. Pieces only combine with the set they were cut with: ` +
          'use cards that were made together. Both sets still work on their own.'
      );
    }
    if (header.threshold !== agreed.threshold) {
      throw new RecoveryError(
        'pieces-from-different-sets',
        `this piece says ${header.threshold} pieces are needed, and ${already} ` +
          `${kept.length === 1 ? 'says' : 'say'} ${agreed.threshold}, so they cannot be ` +
          'from the same set. Check this one against its card, or take the others out first.'
      );
    }
  }

  const gathered = [...kept, piece];
  /* The same cap as `combinePieces` has, told as the piece is added. */
  if (gathered.length > MAX_PIECES) {
    throw new RecoveryError(
      'not-enough-pieces',
      `a recovery takes at most ${MAX_PIECES} pieces and this one already has ` +
        `${session.gathered.length}. Remove one before adding another.`
    );
  }

  /* How many are needed comes from the pieces, never from what somebody remembers. */
  return advance({ ...session, threshold: header.threshold, gathered: Object.freeze(gathered) }, now);
}

/** Take one back out — a piece that turned out to be the wrong one. */
export function withdrawPiece(session: RecoverySession, holder: string, now: number): RecoverySession {
  refuseIfOver(session, 'changed');
  const target = holder.trim().toLowerCase();
  const remaining = session.gathered.filter((p) => p.holder.trim().toLowerCase() !== target);
  /* Read again from the pieces that stay. With none left, the number stands until the next one is offered. */
  const threshold = remaining.length > 0 ? readPieceHeader(remaining[0]!.bytes).threshold : session.threshold;
  return advance({ ...session, threshold, gathered: Object.freeze(remaining) }, now);
}

/**
 * Moves a recovery to the state its pieces and the clock now say. It is asked by itself too, since a waiting time
 * ends with nothing happening.
 */
export function advance(session: RecoverySession, now: number): RecoverySession {
  if (terminal(session.state)) return session;

  const enough = session.gathered.length >= session.threshold;
  if (!enough) {
    /* Dropping back below the threshold cancels any waiting period, so a piece
     * removed and re-added does not inherit a clock that was already running. */
    return Object.freeze({
      ...session,
      state: 'gathering' as const,
      readyAt: null
    });
  }

  const readyAt = session.readyAt ?? now + session.waitMs;
  return Object.freeze({
    ...session,
    readyAt,
    state: now >= readyAt ? ('ready' as const) : ('waiting' as const)
  });
}

/**
 * Stops a recovery, by its owner in the waiting time or by whoever started it by mistake.
 * @throws RecoveryError
 */
export function cancelRecovery(session: RecoverySession, because: string): RecoverySession {
  if (session.state === 'completed') {
    throw new RecoveryError(
      'not-enough-pieces',
      'this recovery has already finished. Cancelling it now would change nothing: ' +
        'what is needed is to move the account to a new set of pieces.'
    );
  }
  if (session.state === 'cancelled') return session;
  /* Its pieces go: a recovery stopped as a theft must not leave behind enough to finish it. */
  return Object.freeze({
    ...session,
    state: 'cancelled' as const,
    cancelledBecause: because,
    usedCount: session.gathered.length,
    gathered: Object.freeze([])
  });
}

export interface Recovered {
  readonly secret: Secret;
  readonly session: RecoverySession;
}

/**
 * Finishes a recovery and hands back the secret, only when it is `ready`. Nothing forces it earlier.
 * @throws RecoveryError
 */
export async function completeRecovery(session: RecoverySession, now: number): Promise<Recovered> {
  /* A recovery that is over is refused as over, not as one with too few pieces. */
  refuseIfOver(session, 'completed');

  const current = advance(session, now);
  if (current.state !== 'ready') {
    throw new RecoveryError(
      'not-enough-pieces',
      current.state === 'waiting'
        ? 'this recovery is still inside its waiting period. It can be cancelled from ' +
            'any device the owner still has until then.'
        : `this recovery has ${current.gathered.length} of the ${current.threshold} ` + `pieces it needs.`
    );
  }
  const secret = await combinePieces(current.gathered.map((p) => p.bytes));
  return {
    secret,
    /* The pieces go: a finished recovery is kept, and has no reason to hold the account. */
    session: Object.freeze({
      ...current,
      state: 'completed' as const,
      usedCount: current.gathered.length,
      gathered: Object.freeze([])
    })
  };
}

/** What a screen shows: how far along, and what is still missing. */
export const progress = (
  session: RecoverySession
): {
  readonly have: number;
  readonly need: number;
  readonly state: RecoveryState;
} => ({
  /* A finished recovery has dropped its pieces, so the count is what it used. */
  have: session.gathered.length || session.usedCount,
  need: session.threshold,
  state: session.state
});
