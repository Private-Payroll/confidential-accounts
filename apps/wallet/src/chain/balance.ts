/** The wallet's private side: its running wallet and its balance, both the SDK's own. Decryption is local, and no key is ever
 * sent to the indexer: a viewing key would let its operator read every payment. */
import { ZswapSecretKeys } from '@midnightntwrk/ledger-v9';
import type { ShieldedKeysByEpoch } from '@midnightntwrk/wallet-sdk';
import { DefaultForkSchedule, NoOpTransactionHistoryStorage } from '@midnightntwrk/wallet-sdk';
import { ZswapSecretKeys as V8ZswapSecretKeys } from '@midnightntwrk/wallet-sdk/ledger/v8';
import type { ShieldedWallet as RunningShieldedWallet } from '@midnightntwrk/wallet-sdk/shielded';
import { ShieldedWallet } from '@midnightntwrk/wallet-sdk/shielded';
import type { Identity } from 'midnight-identity';

import { assertWalletAccount } from '../accounts/subwallets.js';
import { INDEXER_HTTP_URL, INDEXER_WS_URL, NETWORK } from '../config.js';

/** What a starter reads of a person's identity: one account's money keys, which are all a worker is given. */
export type MoneyOf = Pick<Identity, 'moneyAt'>;

/** One account's shielded keys. Any other bytes also make a working wallet, whose address this app never shows. */
export const secretKeysFor = (identity: MoneyOf, account: number): ZswapSecretKeys =>
  ZswapSecretKeys.fromSeed(identity.moneyAt(account).zswap);

/** The same account's shielded keys for each ledger version the chain may be on, both from the one seed. */
export const shieldedKeysFor = (identity: MoneyOf, account: number): ShieldedKeysByEpoch => {
  const seed = identity.moneyAt(account).zswap;
  return { v8: V8ZswapSecretKeys.fromSeed(seed), v9: ZswapSecretKeys.fromSeed(seed) };
};

/** How many of the network's events are applied at a time. The SDK's own ten reads the chain about 1.6 times slower; one group is
 * held in memory at once. */
const READ_BATCH_SIZE = 100;

/** The shielded wallet's configuration. */
export const SHIELDED_CONFIG: Parameters<typeof ShieldedWallet>[0] = {
  networkId: NETWORK,
  indexerClientConnection: {
    indexerHttpUrl: INDEXER_HTTP_URL,
    indexerWsUrl: INDEXER_WS_URL
  },
  batchUpdates: { size: READ_BATCH_SIZE },
  /* The configuration requires a history. This one stores nothing; `openedWallet` puts in the one saved with the wallet. */
  txHistoryStorage: new NoOpTransactionHistoryStorage(),
  forks: DefaultForkSchedule
};

/** The SDK's shielded wallet for one account, started from nothing on the account's own derived key.
 * @throws for an account the pickers do not offer */
export async function walletFor(
  identity: MoneyOf,
  account: number,
  configuration = SHIELDED_CONFIG
): Promise<RunningShieldedWallet> {
  assertWalletAccount(account);
  return ShieldedWallet(configuration).startWithKeys(shieldedKeysFor(identity, account));
}

/** The same wallet from its saved text, so that syncing reads only what is new since.
 * @throws the SDK's refusal of a text it cannot open */
export function walletRestoredFrom(serialized: string, configuration = SHIELDED_CONFIG): RunningShieldedWallet {
  return ShieldedWallet(configuration).restore(serialized);
}
