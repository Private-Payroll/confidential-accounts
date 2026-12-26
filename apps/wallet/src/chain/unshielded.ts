/** The wallet's public side: its address and signing key, its running wallet, and its balance of every public token. */
import { nativeToken, type Utxo } from '@midnightntwrk/ledger-v9';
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
  UnshieldedKeystore,
  UnshieldedWallet as RunningUnshieldedWallet
} from '@midnightntwrk/wallet-sdk-unshielded-wallet';
import type { Identity } from 'midnight-identity';

import { isWalletAccount } from '../accounts/subwallets.js';
import { INDEXER_HTTP_URL, INDEXER_WS_URL, NETWORK } from '../config.js';
import { describeFailure } from '../lib/failure-text.js';
import type { BalanceEngine, BalanceState } from './balance.js';
import { withOwnClock } from './balance.js';
import { splitShielded } from './shielded-tokens.js';

const guardAccount = (account: number): void => {
  if (!isWalletAccount(account)) {
    throw new Error(
      `account ${account} is not a wallet this interface offers` +
        (account === 1 ? ' — account 1 is the authority compartment, never a wallet.' : '.')
    );
  }
};

/** The SDK's keystore over the account's NIGHT key. The kind is part of the address: the same bytes under another kind
 * name an address this wallet never shows. */
export function unshieldedKeystoreFor(identity: Identity, account: number): UnshieldedKeystore {
  guardAccount(account);
  return createKeystore({ kind: 'schnorr', secret: identity.moneyAt(account).night }, NETWORK);
}

/** The address ordinary NIGHT transfers, and the faucet, pay into. */
export const unshieldedAddressFor = (identity: Identity, account: number): string =>
  unshieldedKeystoreFor(identity, account).getBech32Address().asString();

/** A public address shortened to its network and both ends of its payload, never only the head. */
export const shortUnshielded = (bech32: string): string => {
  const at = bech32.lastIndexOf('1');
  const payload = at > 0 ? bech32.slice(at + 1) : bech32;
  const network = at > 0 ? bech32.slice(0, at + 1) : '';
  return `${network}${payload.slice(0, 8)}…${payload.slice(-8)}`;
};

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

/** The running public wallet of one account: the SDK's own, its coins chosen by `oneCoinThatCovers`. */
export async function unshieldedWalletFor(identity: Identity, account: number): Promise<RunningUnshieldedWallet> {
  const configuration = {
    networkId: NETWORK,
    indexerClientConnection: {
      indexerHttpUrl: INDEXER_HTTP_URL,
      indexerWsUrl: INDEXER_WS_URL
    },
    txHistoryStorage: new NoOpTransactionHistoryStorage(),
    forks: DefaultForkSchedule
  };
  const Wallet = CustomForkingUnshieldedWallet(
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
  return Wallet.startWithPublicKey(PublicKey.fromKeyStore(unshieldedKeystoreFor(identity, account)));
}

/** Unshielded NIGHT, as the balances record keys it. */
export const NIGHT_UNSHIELDED_RAW = nativeToken().raw;

type Synced = Extract<BalanceState, { name: 'synced' }>;

/** What a completed read says the account holds: NIGHT, and every other public token beside it, keyed by its colour. */
export const syncedFromUnshielded = (balances: Readonly<Record<string, bigint>>, asOf: number): Synced => {
  const { night, others } = splitShielded(balances, NIGHT_UNSHIELDED_RAW);
  return { name: 'synced', night, asOf, others };
};

/** The public balance as the running wallet's own state stream reports it; once a number is shown it stands. */
const startUnshieldedRaw: BalanceEngine = (identity, account, onState) => {
  let stopped = false;
  const tell = (state: BalanceState): void => {
    if (!stopped) onState(state);
  };

  tell({ name: 'connecting' });

  let wallet: RunningUnshieldedWallet | null = null;
  let subscription: { unsubscribe(): void } | null = null;
  let numberShown = false;
  void (async (): Promise<void> => {
    wallet = await unshieldedWalletFor(identity, account);
    if (stopped) {
      void wallet.stop().catch(() => {
        /* already stopping is fine */
      });
      return;
    }
    subscription = wallet.state.subscribe({
      next: (state) => {
        const progress = state.progress;
        if (progress.isConnected && progress.isStrictlyComplete()) {
          numberShown = true;
          tell(syncedFromUnshielded(state.balances, Date.now()));
          return;
        }
        if (numberShown) return; /* the established number stands */
        if (!progress.isConnected) {
          tell({ name: 'connecting' });
          return;
        }
        tell({ name: 'syncing', applied: progress.appliedId, highest: progress.highestTransactionId });
      },
      error: (e: unknown) => {
        if (!numberShown) tell({ name: 'failed', message: describeFailure(e) });
      }
    });
    wallet.start().catch((e: unknown) => {
      if (!numberShown) tell({ name: 'failed', message: describeFailure(e) });
    });
  })().catch((e: unknown) => tell({ name: 'failed', message: describeFailure(e) }));

  return () => {
    stopped = true;
    subscription?.unsubscribe();
    void wallet?.stop().catch(() => {
      /* already stopping is fine */
    });
  };
};

/** The engine the app runs, on the same clock as the private one. */
export const startUnshieldedBalance: BalanceEngine = withOwnClock(startUnshieldedRaw);
