/** The wallet's public side: its signing key and its running wallet. */
import type { Utxo } from '@midnightntwrk/ledger-v9';
import {
  Capabilities,
  createKeystore,
  CustomForkingUnshieldedWallet,
  DefaultForkSchedule,
  NoOpTransactionHistoryStorage,
  PublicKey
} from '@midnightntwrk/wallet-sdk';
import { chooseCoin, type CoinSelection } from '@midnightntwrk/wallet-sdk/capabilities/balancer';
import { V1Builder } from '@midnightntwrk/wallet-sdk/unshielded/v1';
import { Migration, V2Builder } from '@midnightntwrk/wallet-sdk/unshielded/v2';
import type {
  DefaultUnshieldedConfiguration,
  UnshieldedKeystore,
  UnshieldedWallet as RunningUnshieldedWallet
} from '@midnightntwrk/wallet-sdk-unshielded-wallet';

import { assertWalletAccount } from '../accounts/subwallets.js';
import { INDEXER_HTTP_URL, INDEXER_WS_URL, NETWORK } from '../config.js';
import type { MoneyOf } from './balance.js';

/** The SDK's keystore over the account's NIGHT key. The kind is part of the address: the same bytes under another kind
 * name an address this wallet never shows. */
export function unshieldedKeystoreFor(identity: MoneyOf, account: number): UnshieldedKeystore {
  assertWalletAccount(account);
  return createKeystore({ kind: 'schnorr', secret: identity.moneyAt(account).night }, NETWORK);
}

/**
 * The smallest one coin that covers the amount, where the wallet has one; else the SDK's own choice. A public deposit
 * is laid out for one coin, and the chain refuses one that spends two.
 */
export const oneCoinThatCovers: CoinSelection<Utxo> = (coins, tokenType, amountNeeded) => {
  const needed = amountNeeded < 0n ? -amountNeeded : amountNeeded;
  return chooseCoin(
    coins.some((c) => c.type === tokenType && c.value >= needed) ? coins.filter((c) => c.value >= needed) : coins,
    tokenType
  );
};

/** The public wallet's configuration. It names no node: with one, the SDK opens a connection to it for this part alone. */
export const UNSHIELDED_CONFIG: DefaultUnshieldedConfiguration = {
  networkId: NETWORK,
  indexerClientConnection: {
    indexerHttpUrl: INDEXER_HTTP_URL,
    indexerWsUrl: INDEXER_WS_URL
  },
  txHistoryStorage: new NoOpTransactionHistoryStorage(),
  forks: DefaultForkSchedule
};

/** The SDK's public wallet, its coins chosen by `oneCoinThatCovers`. */
const unshieldedWallet = (configuration: DefaultUnshieldedConfiguration) =>
  CustomForkingUnshieldedWallet(
    { ...configuration, chainVersionProbe: Capabilities.makeIndexerChainVersionProbe(configuration) },
    { builder: new V1Builder().withDefaults(), configuration },
    {
      builder: new V2Builder()
        .withDefaults()
        .withMigration(() => Migration.makeCrossLedgerMigration())
        .withCoinSelection(() => oneCoinThatCovers),
      configuration
    }
  );

/** The running public wallet of one account, started from nothing. */
export async function unshieldedWalletFor(
  identity: MoneyOf,
  account: number,
  configuration = UNSHIELDED_CONFIG
): Promise<RunningUnshieldedWallet> {
  return unshieldedWallet(configuration).startWithPublicKey(
    PublicKey.fromKeyStore(unshieldedKeystoreFor(identity, account))
  );
}

/** The same wallet from its saved text.
 * @throws the SDK's refusal of a text it cannot open */
export const unshieldedRestoredFrom = (serialized: string, configuration: DefaultUnshieldedConfiguration) =>
  unshieldedWallet(configuration).restore(serialized);
