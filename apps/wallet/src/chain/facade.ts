/** The SDK's `WalletFacade` over one account: it balances, pays fees, proves and submits, and nothing here does any of it. */
import type { WalletSeeds } from '@midnightntwrk/wallet-sdk';
import { DefaultForkSchedule, NoOpTransactionHistoryStorage, WalletFacade } from '@midnightntwrk/wallet-sdk';
import type { DefaultConfiguration, InitParams } from '@midnightntwrk/wallet-sdk-facade';
import type { Identity } from 'midnight-identity';
import { websocketNodeOf } from 'vaults-core/core/networks.js';

import { assertWalletAccount } from '../accounts/subwallets.js';
import { INDEXER_HTTP_URL, INDEXER_WS_URL, NETWORK, NETWORK_ENDPOINTS } from '../config.js';
import { coinPublicKeyOf, type shieldedKeysFor, walletFor, walletRestoredFrom } from './balance.js';
import { dustWalletFor } from './dust.js';
import { restorableAs } from './snapshot.js';
import { unshieldedWalletFor } from './unshielded.js';

/** The node a transaction is submitted to: the network record's, over its websocket. */
export const NODE_RPC_URL = websocketNodeOf(NETWORK_ENDPOINTS);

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

/** The facade over one account's three wallets, made by the same functions the balance screens use; it starts nothing.
 * @param from a saved snapshot of the private part, used only when it is this account's own on this network with nothing in flight:
 *   another account's would pay from that account's coins */
export async function facadeFor(
  identity: Identity,
  account: number,
  provingService: FacadeProving,
  overrides: FacadeServiceOverrides = {},
  from: { readonly restoreShieldedFrom?: string } = {}
): Promise<WalletFacade> {
  const shielded = async () => {
    if (
      from.restoreShieldedFrom !== undefined &&
      restorableAs(from.restoreShieldedFrom, coinPublicKeyOf(identity, account), NETWORK)
    ) {
      try {
        return walletRestoredFrom(from.restoreShieldedFrom);
      } catch {
        /* a cache miss: the cold door below */
      }
    }
    return walletFor(identity, account);
  };
  return WalletFacade.init({
    /* Nothing about payments is kept in any store. */
    configuration: {
      ...FACADE_CONFIG,
      txHistoryStorage: new NoOpTransactionHistoryStorage()
    },
    shielded,
    unshielded: () => unshieldedWalletFor(identity, account),
    dust: () => dustWalletFor(identity, account),
    provingService: () => provingService,
    ...overrides
  });
}

/** Starts what a page's payment uses. The DUST wallet stays stopped: the company's fee payer pays the fee, and reading DUST beside
 * the private coins only slows the read the payment waits for. */
export async function startForAPage(
  facade: Pick<WalletFacade, 'shielded' | 'unshielded' | 'transactionLifecycleService'>,
  keys: { readonly shielded: ReturnType<typeof shieldedKeysFor> }
): Promise<void> {
  await Promise.all([
    facade.shielded.start(keys.shielded),
    facade.unshielded.start(),
    facade.transactionLifecycleService.start()
  ]);
}

/** The account's own three seeds, which `facade.start` derives each ledger version's keys from.
 * @throws for an account the pickers do not offer */
export const seedsFor = (identity: Identity, account: number): WalletSeeds => {
  assertWalletAccount(account);
  const money = identity.moneyAt(account);
  return { shielded: money.zswap, unshielded: money.night, dust: money.dust };
};
