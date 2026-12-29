/** The wallet's DUST side, which every fee is paid from: its address, its running wallet and its balance. */
import { DustSecretKey } from '@midnightntwrk/ledger-v9';
import { DefaultForkSchedule, NoOpTransactionHistoryStorage } from '@midnightntwrk/wallet-sdk';
import { DustSecretKey as V8DustSecretKey } from '@midnightntwrk/wallet-sdk/ledger/v8';
import { DustAddress } from '@midnightntwrk/wallet-sdk-address-format';
import type { DustKeysByEpoch, DustWallet as RunningDustWallet } from '@midnightntwrk/wallet-sdk-dust-wallet';
import type { Identity } from 'midnight-identity';
import { projectionsDustWallet } from 'vaults-core/midnight/projections-dust-wallet.js';

import { assertWalletAccount } from '../accounts/subwallets.js';
import { INDEXER_HTTP_URL, INDEXER_WS_URL, NETWORK } from '../config.js';
import { describeFailure } from '../lib/failure-text.js';
import type { BalanceEngine, BalanceState } from './balance.js';
import { withOwnClock } from './balance.js';

/** One account's DUST key. Any other role's bytes also make a valid DUST address, which nothing is ever credited to. */
export function dustSecretKeyFor(identity: Identity, account: number): DustSecretKey {
  assertWalletAccount(account);
  return DustSecretKey.fromSeed(identity.moneyAt(account).dust);
}

/** The account's DUST key for each ledger version the chain may be on, both from the one seed.
 * @throws for an account the pickers do not offer */
export function dustKeysFor(identity: Identity, account: number): DustKeysByEpoch {
  assertWalletAccount(account);
  const seed = identity.moneyAt(account).dust;
  return { v8: V8DustSecretKey.fromSeed(seed), v9: DustSecretKey.fromSeed(seed) };
}

/** One account's DUST address, where generated DUST is credited. */
export const dustAddressFor = (identity: Identity, account: number): string =>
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
  /* The configuration requires one. This one keeps nothing about payments in any store. */
  txHistoryStorage: new NoOpTransactionHistoryStorage(),
  forks: DefaultForkSchedule
} as const;

/** The SDK's dust wallet for one account: syncing by projections and started on the newest block's ledger version, the same wallet
 * the service's fee payer runs. */
export async function dustWalletFor(identity: Identity, account: number): Promise<RunningDustWallet> {
  return (await projectionsDustWallet(DUST_CONFIG)).startWithKeys(dustKeysFor(identity, account));
}

/** The DUST balance from the running wallet's own state. It grows with time, so it is the balance at `asOf`, in SPECKs, and a later
 * read is larger with nothing having arrived. */
const startDustRaw: BalanceEngine = (identity, account, onState) => {
  let stopped = false;
  const tell = (state: BalanceState): void => {
    if (!stopped) onState(state);
  };

  tell({ name: 'connecting' });

  let wallet: RunningDustWallet | null = null;
  let subscription: { unsubscribe(): void } | null = null;
  let numberShown = false;
  void (async (): Promise<void> => {
    wallet = await dustWalletFor(identity, account);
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
          const asOf = Date.now();
          tell({ name: 'synced', night: state.balance(new Date(asOf)), asOf });
          return;
        }
        if (numberShown) return; /* the established number stands */
        if (!progress.isConnected) {
          tell({ name: 'connecting' });
          return;
        }
        tell({ name: 'syncing', applied: progress.appliedIndex, highest: progress.highestIndex });
      },
      error: (e: unknown) => {
        if (!numberShown) tell({ name: 'failed', message: describeFailure(e) });
      }
    });
    wallet.start(dustKeysFor(identity, account)).catch((e: unknown) => {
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

/** The engine the app runs, on the same clock as the other two. */
export const startDustBalance: BalanceEngine = withOwnClock(startDustRaw);
