/** What became of the payments of the open wallet, asked of its worker for the home screen. */
import type { Identity } from 'midnight-identity/keys/derivation';

import { LOOK_EVERY_MS } from './seen-on-the-chain.js';
import type { PendingOutcome, PendingSend, SendAsked } from './send-record.js';
import { theWalletsWorker } from './the-wallets-worker.js';
import type { WalletAsks } from './wallet-asks.js';

type SendFollowed = WalletAsks['sends-followed']['ask']['sends'][number];

export interface FollowsSends {
  /** Has an account's payments followed until what it returns is called, telling how one ended as often as it is seen. */
  readonly follow: (
    account: number,
    sends: readonly SendFollowed[],
    heard: (key: string, outcome: PendingOutcome) => void
  ) => () => void;
  /** Asks the chain once more of a payment not confirmed; null when it did not say. */
  readonly lookOnceMore: (send: SendAsked) => Promise<PendingOutcome | null>;
}

/** What is asked about a payment, taken from its record. */
export const askedOf = ({ identifiers, kind, parts, ttlAt, feeSpent, fromBlock }: PendingSend): SendAsked => ({
  identifiers,
  kind,
  ...(parts !== undefined && { parts }),
  ttlAt,
  ...(feeSpent !== undefined && { feeSpent }),
  ...(fromBlock !== undefined && { fromBlock })
});

export const followedByTheWorker = (identity: Identity, againAfterMs = LOOK_EVERY_MS): FollowsSends => ({
  follow: (account, sends, heard) => {
    let isOver = false;
    let again: ReturnType<typeof setTimeout> | undefined;
    let letGo = (): void => undefined;
    const ask = async (): Promise<void> => {
      try {
        const asked = theWalletsWorker(identity).ask(
          'sends-followed',
          { account, sends },
          { news: ({ key, outcome }) => heard(key, outcome) }
        );
        ({ letGo } = asked);
        await asked.answer;
      } catch (cause) {
        /* A worker that ended is started again by the next ask. */
        console.warn('Payments on their way could not be looked at. The next look tries again.', cause);
      }
      if (!isOver) again = setTimeout(() => void ask(), againAfterMs);
    };
    void ask();
    return () => {
      isOver = true;
      clearTimeout(again);
      letGo();
    };
  },
  lookOnceMore: async (send) => theWalletsWorker(identity).ask('look-once-more', send).answer
});
