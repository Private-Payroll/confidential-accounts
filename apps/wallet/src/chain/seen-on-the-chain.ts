/** What the chain says of a transaction this wallet holds: how its answers are read, and asked for again. */

/** One part of a transaction as the chain reports it: 0 is the part that always runs, else an intent's number. */
export interface ChainSegment {
  readonly id: number;
  readonly success: boolean;
}

/** The chain's answer for one identifier. `found: false` is an answer; an indexer that gave none throws instead. */
export type ChainAnswer =
  | { readonly found: false }
  | {
      readonly found: true;
      readonly status: string;
      /** Absent when the chain reported none, which never means that every part succeeded. */
      readonly segments?: readonly ChainSegment[] | undefined;
    };

/** The chain as a send reads it beside its submission. */
export interface ChainReader {
  readonly status: (identifier: string) => Promise<ChainAnswer>;
  /** The newest block's own time, epoch ms, or null when the indexer names no block. */
  readonly newestBlockTime: () => Promise<number | null>;
}

const KNOWN_STATUSES: readonly string[] = ['SUCCESS', 'FAILURE', 'PARTIAL_SUCCESS'];

/** Whether an answer is one this wallet may act on: the indexer's type says it may one day answer another. */
export const isKnownStatus = (status: string): boolean => KNOWN_STATUSES.includes(status);

/** The indexer's answer, with the result of each part kept. */
export function answerFromTransactions(
  transactions: readonly {
    readonly __typename?: string;
    readonly transactionResult?: {
      readonly status: string;
      readonly segments?: readonly ChainSegment[] | null;
    };
  }[]
): ChainAnswer {
  for (const tx of transactions) {
    if (tx.__typename === 'RegularTransaction' && tx.transactionResult) {
      const segments = tx.transactionResult.segments ?? undefined;
      return {
        found: true,
        status: tx.transactionResult.status,
        segments: segments?.map((seg) => ({ id: seg.id, success: seg.success }))
      };
    }
  }
  return { found: false };
}

/**
 * One transaction asked about under each of its identifiers until one is found.
 *
 * @returns What was found; `found: false` when the indexer answered and held none; null when it answered nothing.
 */
export async function answerFor(
  identifiers: readonly string[],
  status: ChainReader['status']
): Promise<ChainAnswer | null> {
  let answer: ChainAnswer | null = null;
  for (const identifier of identifiers) {
    try {
      const said = await status(identifier);
      if (said.found) return said;
      answer = said;
    } catch {
      /* Silence says nothing of the chain, so it is never read as "not found". */
    }
  }
  return answer;
}

/** Where a transaction's own part stands; `unread` when the chain gave no answer this wallet can act on. */
export type OwnPart = 'landed' | 'failed' | 'not-yet' | 'unread';

/**
 * Where this wallet's own part of a transaction stands. A payer can add a failing part of its own beside it, so a whole
 * transaction's status decides only when every part shares it.
 *
 * @param answer What the chain said, or null when it said nothing.
 * @param own The numbers of the parts that are this wallet's; absent when every part is.
 */
export function ownPartOf(answer: ChainAnswer | null, own?: readonly number[]): OwnPart {
  if (answer === null) return 'unread';
  if (!answer.found) return 'not-yet';
  if (answer.status === 'SUCCESS') return 'landed';
  if (answer.status === 'FAILURE') return 'failed';
  if (!isKnownStatus(answer.status)) return 'unread';
  if (own === undefined) return 'failed';
  if (answer.segments === undefined) return 'unread';
  const results = own
    .filter((id) => id !== 0)
    .map((id) => answer.segments?.find((segment) => segment.id === id)?.success);
  if (results.every((success) => success === true)) return 'landed';
  return results.every((success) => success === false) ? 'failed' : 'unread';
}

/** How long the indexer is waited for to show a transaction the node says is final. */
export const SHOWN_ONCE_FINAL_MS = 30_000;

/** How often a transaction with no answer yet is asked about again. */
export const LOOK_EVERY_MS = 15_000;

/**
 * Asks about one transaction again and again, one question at a time, until `look` answers.
 *
 * @param look One look at the chain: its answer, or null to ask again. One that throws is asked again.
 * @param everyMs How long between looks; the first comes after as long.
 * @returns The answer, and `stop`, which ends the asking and leaves the answer unsettled.
 */
export function watchedOnTheChain<T>(
  look: () => Promise<T | null>,
  everyMs: number
): { readonly answered: Promise<T>; readonly stop: () => void } {
  let timer: ReturnType<typeof setInterval> | undefined;
  let stopped = false;
  const stop = (): void => {
    stopped = true;
    clearInterval(timer);
  };
  const answered = new Promise<T>((resolve) => {
    let asking = false;
    const round = async (): Promise<void> => {
      if (asking) return;
      asking = true;
      try {
        const answer = await look();
        if (answer !== null && !stopped) {
          stop();
          resolve(answer);
        }
      } catch {
        /* A look that failed answered nothing: the next round asks again. */
      } finally {
        asking = false;
      }
    };
    timer = setInterval(() => void round(), everyMs);
  });
  return { answered, stop };
}
