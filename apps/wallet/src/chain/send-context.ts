/**
 * What the send screen sends through: the network this wallet is built for, or a rehearsal over a pretend chain. Both are
 * run by the wallet's worker, and the live one dials the indexer and the network's node, and nothing else.
 */
import type { Identity } from 'midnight-identity';
import { createContext } from 'react';

import { openWalletId } from '../accounts/wallets-held.js';
import type { RehearsalScenario } from './rehearsal.js';
import type { SendPlan, SendState } from './send.js';
import { type SendOnScreen, type SendWay, startSend } from './send-from-the-screen.js';
import type { SendRecords } from './send-record.js';
import { fetchNetworkTerms } from './terms.js';
import { theWalletsWorker } from './the-wallets-worker.js';

export interface SendWiring {
  /** The network this wallet is built for; null only where a test shows the rehearsal alone. */
  readonly live: {
    /** Without the payment records: the caller hands those in, and no payment leaves without them. */
    readonly doorsFor: (identity: Identity, account: number) => SendWay;
    /** The network's terms, asked of the indexer; shown once, and never in the way of a payment. */
    readonly fetchTerms: () => Promise<{ hash: string; url: string }>;
  } | null;
  /** The pretend chain. */
  readonly rehearsalDoorsFor: (identity: Identity, account: number, scenario: RehearsalScenario) => SendWay;
  /** The engine itself, which a screen's test replaces to drive its states. */
  readonly start: (
    way: SendWay & { readonly pending?: SendRecords },
    plan: SendPlan,
    onState: (state: SendState) => void
  ) => SendOnScreen;
}

/** The way to the real chain for one account, through the wallet that runs for it. */
export const liveDoors = (identity: Identity, account: number): SendWay => ({
  account,
  walletId: openWalletId(),
  worker: () => theWalletsWorker(identity)
});

/** The way to a pretend chain of its own, begun at the first press and ended by `stop`. */
function rehearsalWay(identity: Identity, account: number, scenario: RehearsalScenario): SendWay {
  const name = crypto.randomUUID();
  return {
    account,
    walletId: openWalletId(),
    pretend: { name, scenario },
    worker: () => theWalletsWorker(identity),
    stop: async () => theWalletsWorker(identity).endPretend(name)
  };
}

export const SendContext = createContext<SendWiring>({
  live: { doorsFor: liveDoors, fetchTerms: fetchNetworkTerms },
  rehearsalDoorsFor: rehearsalWay,
  start: startSend
});
