/** The fee payer's own view of the network's DUST: how far it has read, when it is stuck, and how long a fee waits for it. */
import { Predicate } from 'effect';

import { causesOf, submissionRejectionOf } from './wallet-sdk-failure.js';

/* The wallet SDK's tags for DUST trees at no recent block and a wallet holding no keys; it exports neither as a check. */
const STUCK_TAGS = [
  'DustTreesNotAtBlock',
  '@midnightntwrk/wallet-sdk-runtime/abstractions/StartMaterial/MissingStartAuxError'
] as const;

/** Whether a balancing failed for one of the two reasons a rebuilt wallet clears. */
export const dustWalletStuck = (e: unknown): boolean =>
  causesOf(submissionRejectionOf(e)).some((c) => STUCK_TAGS.some((tag) => Predicate.isTagged(c, tag)));

/** A DUST wallet's sync progress, as the wallet library reports it. */
interface DustProgress {
  readonly highestIndex?: bigint | number;
  isStrictlyComplete(): boolean;
}

const isDustProgress = (p: unknown): p is DustProgress =>
  typeof p === 'object' &&
  p !== null &&
  'isStrictlyComplete' in p &&
  typeof p.isStrictlyComplete === 'function' &&
  (!('highestIndex' in p) || ['bigint', 'number', 'undefined'].includes(typeof p.highestIndex));

/**
 * The block height a DUST view covers: the height its last finished pass recorded, while it reports itself complete.
 *
 * @param progress The DUST wallet's sync progress.
 * @returns The height, or null for a view catching up, disconnected, never synced or unreadable.
 */
export const dustViewHeight = (progress: unknown): bigint | null => {
  try {
    if (!isDustProgress(progress) || !progress.isStrictlyComplete()) return null;
    const height = BigInt(progress.highestIndex ?? 0);
    return height > 0n ? height : null;
  } catch {
    /* Every caller reads no height as a view that has not caught up. */
    return null;
  }
};

/** Whether a view covering `covered` (from dustViewHeight) has reached block `height`. */
export const dustViewCovers = (covered: bigint | null, height: bigint): boolean =>
  covered !== null && covered >= height;

/** The fee payer's own view of the network's DUST, one per wallet and shared by every fee payer built over it. */
export interface FeePayerView {
  /** The block height this wallet's DUST view covers (`dustViewHeight`), or null while it covers none. */
  applied(): bigint | null;
  /** The height of the newest block the indexer holds, read now. Throws when the indexer does not answer. */
  tip(): Promise<bigint>;
  /** Whether this wallet's own history shows its DUST side of the transaction with this hash. */
  shows(transactionHash: string): Promise<boolean>;
  /** What an operator needs to read a refusal: applied of tip, coins free and booked, the balance. */
  numbers(): string;
  /** Where a refusal and a refused spend proof are written down for the operator. */
  note(line: string): void;
  /** The hash of the last payment the network accepted from this wallet and the view has not shown yet. */
  lastAccepted: string | null;
  /** The time of the newest finalized block in milliseconds, which a deadline is held to; absent, none can be judged. */
  chainTime?(): Promise<number>;
}

/** How long a fee waits for the view, how long one write may run, and the clock it waits by. */
export interface ViewTiming {
  readonly waitMs: number;
  readonly pollMs: number;
  now(): number;
  sleep(ms: number): Promise<void>;
}

/** The fee payer's timing. The view is read whole each time, 13 to 28 s on preprod, and a fee may need two reads and the pause between them; the write limit is the lane's own (four of the slowest writes and the waits between them). */
export const VIEW_TIMING: ViewTiming = {
  waitMs: 120_000,
  pollMs: 1_000,
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms))
};
