import type { WalletFacade } from '@midnightntwrk/wallet-sdk';
import type { Identity } from 'midnight-identity';
import { createContext } from 'react';

import { facadeFor, seedsFor } from './facade.js';
import { makeBrowserProvingService } from './proving.js';
import type { RehearsalScenario } from './rehearsal.js';
import { rehearsalDoors } from './rehearsal.js';
import type { SendDoors } from './send.js';
import { startSend } from './send.js';
import { fetchNetworkTerms } from './terms.js';
import { unshieldedKeystoreFor } from './unshielded.js';

/**
 * What the send screen sends through: the network this wallet is built for, or a rehearsal over a pretend chain. The live
 * doors dial the indexer and the network's node, and nothing else.
 */

/** Doors for one account. Without its payment records: the caller hands those in, and no payment leaves without them. */
export type LiveDoors = Omit<SendDoors, 'pending'> & { readonly stop?: () => Promise<void> };

export interface SendWiring {
  /** The network this wallet is built for; null only where a test shows the rehearsal alone. */
  readonly live: {
    readonly doorsFor: (identity: Identity, account: number) => LiveDoors;
    /** The network's terms, asked of the indexer; shown once, and never in the way of a payment. */
    readonly fetchTerms: () => Promise<{ hash: string; url: string }>;
  } | null;
  /** The pretend chain. */
  readonly rehearsalDoorsFor: (
    identity: Identity,
    account: number,
    scenario: RehearsalScenario
  ) => SendDoors & { readonly stop?: () => Promise<void> };
  /** The engine itself, which a screen's test replaces to drive its states. */
  readonly start: typeof startSend;
}

/** Doors to the real chain for one account. The wallet behind them starts at the first press and serves every send. */
export function liveDoors(identity: Identity, account: number): LiveDoors & { readonly stop: () => Promise<void> } {
  let running: Promise<WalletFacade> | null = null;
  const facade = (): Promise<WalletFacade> => {
    running ??= (async () => {
      const started = await facadeFor(identity, account, makeBrowserProvingService());
      await started.start(seedsFor(identity, account));
      return started;
    })();
    return running;
  };
  return {
    facade,
    /* Derived per call, so no signing key is held between payments. */
    signSegment: () => unshieldedKeystoreFor(identity, account).signDataAsync,
    ownUnshieldedHex: unshieldedKeystoreFor(identity, account).getAddress(),
    stop: async () => {
      if (!running) return;
      const f = await running.catch(() => null);
      running = null;
      await f?.stop().catch(() => {
        /* already stopping is fine */
      });
    }
  };
}

export const SendContext = createContext<SendWiring>({
  live: { doorsFor: liveDoors, fetchTerms: fetchNetworkTerms },
  rehearsalDoorsFor: (identity, account, scenario) => rehearsalDoors(identity, account, scenario),
  start: startSend
});
