/** The wallet's DUST side, which every fee is paid from: its address and its running wallet. */
import { DustSecretKey } from '@midnightntwrk/ledger-v9';
import { DefaultForkSchedule, NoOpTransactionHistoryStorage } from '@midnightntwrk/wallet-sdk';
import { DustSecretKey as V8DustSecretKey } from '@midnightntwrk/wallet-sdk/ledger/v8';
import { DustAddress } from '@midnightntwrk/wallet-sdk-address-format';
import type { DustKeysByEpoch, DustWallet as RunningDustWallet } from '@midnightntwrk/wallet-sdk-dust-wallet';
import type { ProjectionsDustConfiguration, WatchedDust } from 'vaults-core/midnight/projections-dust-wallet.js';
import { projectionsDustWallet } from 'vaults-core/midnight/projections-dust-wallet.js';

import { assertWalletAccount } from '../accounts/subwallets.js';
import { INDEXER_HTTP_URL, INDEXER_WS_URL, NETWORK } from '../config.js';
import type { MoneyOf } from './balance.js';

/** One account's DUST key. Any other role's bytes also make a valid DUST address, which nothing is ever credited to. */
export function dustSecretKeyFor(identity: MoneyOf, account: number): DustSecretKey {
  assertWalletAccount(account);
  return DustSecretKey.fromSeed(identity.moneyAt(account).dust);
}

/** The account's DUST key for each ledger version the chain may be on, both from the one seed.
 * @throws for an account the pickers do not offer */
export function dustKeysFor(identity: MoneyOf, account: number): DustKeysByEpoch {
  assertWalletAccount(account);
  const seed = identity.moneyAt(account).dust;
  return { v8: V8DustSecretKey.fromSeed(seed), v9: DustSecretKey.fromSeed(seed) };
}

/** One account's DUST address, where generated DUST is credited. */
export const dustAddressFor = (identity: MoneyOf, account: number): string =>
  DustAddress.encodePublicKey(NETWORK, dustSecretKeyFor(identity, account).publicKey);

/** The dust wallet's configuration. `feeBlocksMargin` is how many blocks of fee drift the SDK allows for when it computes a fee, at
 * the value Midnight's own guide sets. */
export const DUST_CONFIG = {
  networkId: NETWORK,
  costParameters: { feeBlocksMargin: 5 },
  indexerClientConnection: {
    indexerHttpUrl: INDEXER_HTTP_URL,
    indexerWsUrl: INDEXER_WS_URL
  },
  /* The configuration requires a history. This one stores nothing; `openedWallet` puts in the one saved with the wallet. */
  txHistoryStorage: new NoOpTransactionHistoryStorage(),
  forks: DefaultForkSchedule
} as const;

/** The SDK's dust wallet for one account: syncing by projections and started on the newest block's ledger version, the same wallet
 * the service's fee payer runs. */
export async function dustWalletFor(
  identity: MoneyOf,
  account: number,
  configuration: ProjectionsDustConfiguration = DUST_CONFIG,
  watched?: WatchedDust
): Promise<RunningDustWallet> {
  return (await projectionsDustWallet(configuration, watched)).startWithKeys(dustKeysFor(identity, account));
}

/** The same wallet from its saved text.
 * @throws the SDK's refusal of a text it cannot open */
export const dustRestoredFrom = async (
  serialized: string,
  configuration: ProjectionsDustConfiguration,
  watched: WatchedDust
): Promise<RunningDustWallet> => (await projectionsDustWallet(configuration, watched)).restore(serialized);
