/** Waits until the wallet has read the chain far enough to pay, and gives up when the chain stops or goes quiet. */

import type { ReadingProgress, WalletPartForBalancing } from './balance-for-page.js';
import { ChainUnread } from './balance-refused.js';

/**
 * How long the read may go without moving before the wallet gives up; every report that moved restarts it. Set well
 * clear of the 30 s a wallet started from nothing may take to hear its first answer.
 */
export const CHAIN_SILENCE_GIVE_UP_MS = 120_000;

export const CHAIN_WOULD_NOT_ANSWER =
  'this wallet could not reach the network to find your coins, so it paid nothing. Check your connection ' +
  'and try again; if your connection is working, the network may be unavailable, so try again later. ' +
  'Nothing has been paid.';

const CHAIN_STOPPED =
  'this wallet stopped reading the network before it had found your coins, so it paid nothing. Check your ' +
  'connection and try again. Nothing has been paid.';

export const CHAIN_WENT_QUIET =
  'this wallet stopped hearing from the network part of the way through finding your coins, so it paid ' +
  'nothing. Check your connection and try again. Nothing has been paid.';

export interface WaitingForTheChain {
  /** Called once, when the wallet has to wait for the chain before it can pay. */
  readonly onReading?: () => void;
  /** Called on every report that shows the read has moved. Never from a clock. */
  readonly onRead?: () => void;
  /** Called once the wallet has read the chain and is about to add its coins: the last moment nothing is booked. */
  readonly onBalancing?: () => void;
  /** Asked after the wait and before anything is booked: false stops here. */
  readonly stillWanted?: () => boolean;
  /** Hands the finished transaction to the page and says whether it went; `false` (the page was answered already) lets the booked coins go. */
  readonly handOver?: (finished: string) => boolean;
  readonly giveUpMs?: number;
  readonly timers?: {
    set(run: () => void, ms: number): unknown;
    clear(handle: unknown): void;
  };
}

const isTimer = (handle: unknown): handle is ReturnType<typeof setTimeout> =>
  typeof handle === 'number' || (typeof handle === 'object' && handle !== null);

const realTimers = {
  set: (run: () => void, ms: number): unknown => setTimeout(run, ms),
  clear: (handle: unknown): void => {
    if (isTimer(handle)) clearTimeout(handle);
  }
};

/**
 * Resolves once every part that will pay is connected and read to the end; refuses, nothing booked, if the chain stays
 * silent past `giveUpMs` or a part's reports end or fail. Read to the end is only what the indexer has served.
 */
export function untilItHasReadTheChain(
  parts: readonly (WalletPartForBalancing | undefined)[],
  watch: WaitingForTheChain = {}
): Promise<void> {
  const timers = watch.timers ?? realTimers;
  return new Promise<void>((resolve, reject) => {
    if (parts.length === 0 || parts.some((p) => p === undefined)) {
      reject(
        new ChainUnread(
          'this wallet could not tell whether it is up to date with the network, so it paid nothing. Try again, ' +
            'and if it happens again this wallet cannot pay this deposit. Nothing has been paid.'
        )
      );
      return;
    }
    const seen: (ReadingProgress | null)[] = parts.map(() => null);
    /* What each part last said about how far it had got, to tell a report that moved from one that did not. */
    const where: (string | null)[] = parts.map(() => null);
    const subscriptions: { unsubscribe(): void }[] = [];
    let over = false;
    let told = false;
    let silence: unknown = null;
    let everConnected = false;
    const finish = (failure?: Error): void => {
      if (over) return;
      over = true;
      if (silence !== null) timers.clear(silence);
      silence = null;
      for (const s of subscriptions) s.unsubscribe();
      if (failure) reject(failure);
      else resolve();
    };
    /* Re-armed on every report that moved, and only on one; never cleared while the read is incomplete. */
    const armSilence = (): void => {
      if (silence !== null) timers.clear(silence);
      silence = timers.set(
        () => finish(new ChainUnread(everConnected ? CHAIN_WENT_QUIET : CHAIN_WOULD_NOT_ANSWER)),
        watch.giveUpMs ?? CHAIN_SILENCE_GIVE_UP_MS
      );
    };
    const look = (): void => {
      if (over) return;
      if (seen.every((p) => p !== null && p.isConnected && p.isStrictlyComplete())) {
        finish();
        return;
      }
      if (!told) {
        told = true;
        watch.onReading?.();
      }
    };
    const heard = (i: number, progress: ReadingProgress): void => {
      seen[i] = progress;
      if (progress.isConnected) everConnected = true;
      /* Moved means it says something new, in the part's own words: a report that repeats itself is silence. */
      const at = `${String(progress.isConnected)}|${String(progress.appliedIndex ?? progress.appliedId)}|${String(progress.highestIndex ?? progress.highestTransactionId)}`;
      const moved = at !== where[i];
      where[i] = at;
      if (!moved) {
        look();
        return;
      }
      armSilence();
      watch.onRead?.();
      look();
    };
    armSilence();
    parts.forEach((part, i) => {
      if (over) return;
      const subscription = part!.state.subscribe({
        next: (state) => {
          heard(i, state.progress);
        },
        error: () => finish(new ChainUnread(CHAIN_STOPPED)),
        complete: () => finish(new ChainUnread(CHAIN_STOPPED))
      });
      if (over) subscription.unsubscribe();
      else subscriptions.push(subscription);
    });
    look();
  });
}
