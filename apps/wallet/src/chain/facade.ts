/** The SDK's `WalletFacade` over one account: it balances, pays fees, proves and submits, and nothing here does any of it. */
import type { WalletSeeds } from '@midnightntwrk/wallet-sdk';
import { DefaultForkSchedule, WalletFacade } from '@midnightntwrk/wallet-sdk';
import type { DefaultConfiguration, InitParams } from '@midnightntwrk/wallet-sdk-facade';

import { assertWalletAccount } from '../accounts/subwallets.js';
import { INDEXER_HTTP_URL, INDEXER_WS_URL, NETWORK, NODE_RPC_URL } from '../config.js';
import type { MoneyOf } from './balance.js';

/** The one configuration the facade and its three wallets share. `feeBlocksMargin` is how many blocks of fee drift a fee allows for,
 * at the value Midnight's own guide sets. */
export const FACADE_CONFIG = {
  networkId: NETWORK,
  costParameters: { feeBlocksMargin: 5 },
  relayURL: new URL(NODE_RPC_URL),
  indexerClientConnection: {
    indexerHttpUrl: INDEXER_HTTP_URL,
    indexerWsUrl: INDEXER_WS_URL
  },
  forks: DefaultForkSchedule
} as const;

/** The proving service the facade is handed: one proof per transaction, at the protocol version it was built for. */
export type FacadeProving = Awaited<ReturnType<NonNullable<InitParams<DefaultConfiguration>['provingService']>>>;

/** For a caller that must never prove, such as one that reads balances: reaching it is a defect, and it says so. */
export const failingProving: FacadeProving = {
  prove: () =>
    Promise.reject(
      new Error(
        'this facade was assembled without a prover on purpose: nothing on this ' +
          "path should prove. Inject one of the SDK's proving services to move money."
      )
    )
};

/** The services a test replaces: the SDK's own dial the node and the indexer while the facade is made. The app passes none. */
export type FacadeServiceOverrides = Partial<
  Pick<
    InitParams<DefaultConfiguration>,
    'submissionService' | 'transactionLifecycleService' | 'fetchBlockData' | 'validationService' | 'clock'
  >
>;

/** The facade over three wallets already made or yet to be; it starts nothing.
 * @param history where the facade and, through the configuration it hands each part, the parts write what became of payments */
export const facadeOver = (
  parts: Pick<InitParams<DefaultConfiguration>, 'shielded' | 'unshielded' | 'dust'>,
  history: DefaultConfiguration['txHistoryStorage'],
  provingService: FacadeProving,
  overrides: FacadeServiceOverrides
): Promise<WalletFacade> =>
  WalletFacade.init({
    configuration: { ...FACADE_CONFIG, txHistoryStorage: history },
    ...parts,
    provingService: () => provingService,
    ...overrides
  });

/** The account's own three seeds, which `facade.start` derives each ledger version's keys from.
 * @throws for an account the pickers do not offer */
export const seedsFor = (identity: MoneyOf, account: number): WalletSeeds => {
  assertWalletAccount(account);
  const money = identity.moneyAt(account);
  return { shielded: money.zswap, unshielded: money.night, dust: money.dust };
};
