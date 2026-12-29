/** The wallet's private side: its running wallet and its balance, both the SDK's own. Decryption is local, and no key is ever
 * sent to the indexer: a viewing key would let its operator read every payment. */
import { shieldedToken, ZswapSecretKeys } from '@midnightntwrk/ledger-v9';
import type { ShieldedKeysByEpoch } from '@midnightntwrk/wallet-sdk';
import { DefaultForkSchedule, NoOpTransactionHistoryStorage } from '@midnightntwrk/wallet-sdk';
import { ZswapSecretKeys as V8ZswapSecretKeys } from '@midnightntwrk/wallet-sdk/ledger/v8';
import type { ShieldedWallet as RunningShieldedWallet, ShieldedWalletClass } from '@midnightntwrk/wallet-sdk/shielded';
import { ShieldedWallet } from '@midnightntwrk/wallet-sdk/shielded';
import type { Identity } from 'midnight-identity';

import type { CheckpointOf, WalletCheckpoint } from '../accounts/saved-balances.js';
import { loadWalletCheckpoint, saveWalletCheckpoint } from '../accounts/saved-balances.js';
import { assertWalletAccount } from '../accounts/subwallets.js';
import { openWalletId } from '../accounts/wallets-held.js';
import { INDEXER_HTTP_URL, INDEXER_WS_URL, NETWORK } from '../config.js';
import { describeFailure } from '../lib/failure-text.js';
import type { OtherTokens } from './shielded-tokens.js';
import { splitShielded } from './shielded-tokens.js';

/** What may be said about money. Only `synced` carries a number, with the moment it was true of: a zero shown because nothing
 * answered would tell somebody their money is gone. */
export type BalanceState =
  /** Nothing has answered yet. `quietMs` is set once the silence is long enough to say aloud. */
  | { readonly name: 'connecting'; readonly quietMs?: number }
  /** Events are arriving; the balance is not yet a fact. */
  | { readonly name: 'syncing'; readonly applied: bigint; readonly highest: bigint }
  /** True at `asOf`, fresh or from a checkpoint. `night` is in the line's own smallest unit: STARs, or SPECKs for DUST. `others` is
   * every other token; absent means they were not recorded, never that there are none. */
  | {
      readonly name: 'synced';
      readonly night: bigint;
      readonly asOf: number;
      readonly others?: OtherTokens;
    }
  /** The indexer could not be reached or the sync died. NOT a zero. */
  | { readonly name: 'failed'; readonly message: string };

export type StopBalance = () => void;

/** Starts reading one wallet's balance, reports every change, and returns the way to stop. A screen that leaves or switches must
 * stop it, so that only the wallet on screen is ever syncing. */
export type BalanceEngine = (
  identity: Identity,
  account: number,
  onState: (state: BalanceState) => void
) => StopBalance;

/** One account's shielded keys. Any other bytes also make a working wallet, whose address this app never shows. */
export const secretKeysFor = (identity: Identity, account: number): ZswapSecretKeys =>
  ZswapSecretKeys.fromSeed(identity.moneyAt(account).zswap);

/** The same account's shielded keys for each ledger version the chain may be on, both from the one seed. */
export const shieldedKeysFor = (identity: Identity, account: number): ShieldedKeysByEpoch => {
  const seed = identity.moneyAt(account).zswap;
  return { v8: V8ZswapSecretKeys.fromSeed(seed), v9: ZswapSecretKeys.fromSeed(seed) };
};

/** The public name a checkpoint is filed under: the account's own coin
 * public key, so another wallet's cache can never dress this one. */
export const coinPublicKeyOf = (identity: Identity, account: number): string =>
  secretKeysFor(identity, account).coinPublicKey;

/** How many of the network's events are applied at a time. The SDK's own ten reads the chain about 1.6 times slower; one group is
 * held in memory at once. */
export const READ_BATCH_SIZE = 100;

const configuredWallet = (): ShieldedWalletClass =>
  ShieldedWallet({
    networkId: NETWORK,
    indexerClientConnection: {
      indexerHttpUrl: INDEXER_HTTP_URL,
      indexerWsUrl: INDEXER_WS_URL
    },
    batchUpdates: { size: READ_BATCH_SIZE },
    /* The configuration requires one. This one keeps nothing about payments in any store. */
    txHistoryStorage: new NoOpTransactionHistoryStorage(),
    forks: DefaultForkSchedule
  });

/** The SDK's shielded wallet for one account, started from nothing on the account's own derived key.
 * @throws for an account the pickers do not offer */
export async function walletFor(identity: Identity, account: number): Promise<RunningShieldedWallet> {
  assertWalletAccount(account);
  return configuredWallet().startWithKeys(shieldedKeysFor(identity, account));
}

/** The same wallet from a saved checkpoint, so that syncing reads only what is new since. */
export function walletRestoredFrom(serialized: string): RunningShieldedWallet {
  return configuredWallet().restore(serialized);
}

/** The shielded native token, tNIGHT, as the balances record keys it. */
export const NIGHT_RAW = shieldedToken().raw;

type Synced = Extract<BalanceState, { name: 'synced' }>;

/** What a completed sync says the account holds: NIGHT, and every other private token beside it. */
export const syncedFromBalances = (balances: Readonly<Record<string, bigint>>, asOf: number): Synced => {
  const { night, others } = splitShielded(balances, NIGHT_RAW);
  return { name: 'synced', night, asOf, others };
};

/** What a saved checkpoint shows, with its old moment. One that did not record other tokens says so, by leaving `others` out. */
export const syncedFromCheckpoint = (checkpoint: WalletCheckpoint): Synced =>
  checkpoint.others === undefined
    ? { name: 'synced', night: checkpoint.night, asOf: checkpoint.asOf }
    : {
        name: 'synced',
        night: checkpoint.night,
        asOf: checkpoint.asOf,
        others: checkpoint.others
      };

/** The checkpoint first, then the running wallet's own state. A number on screen stands until a fresher one replaces it: its moment
 * already says how old it is. */
const startBalanceRaw: BalanceEngine = (identity, account, onState) => {
  let stopped = false;
  const tell = (state: BalanceState): void => {
    if (!stopped) onState(state);
  };

  /** Read now, while this wallet is the one open: a sync can finish after the person has turned to another, and its checkpoint must
   * not be filed under that one. */
  const walletId = openWalletId();

  tell({ name: 'connecting' });

  let wallet: RunningShieldedWallet | null = null;
  let subscription: { unsubscribe(): void } | null = null;
  let numberShown = false;

  void (async (): Promise<void> => {
    const kept: CheckpointOf = { identity, walletId, account, coinPublicKey: coinPublicKeyOf(identity, account) };
    const checkpoint = await loadWalletCheckpoint(kept);
    if (stopped) return;
    if (checkpoint) {
      numberShown = true;
      tell(syncedFromCheckpoint(checkpoint));
    }
    try {
      try {
        wallet = checkpoint ? walletRestoredFrom(checkpoint.serialized) : await walletFor(identity, account);
      } catch {
        /* A checkpoint the SDK refuses (a version drift, a bad blob) is a
         * cache miss, never a dead end: fall back to the cold door. */
        wallet = await walletFor(identity, account);
      }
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
            const synced = syncedFromBalances(state.balances, Date.now());
            const { night, others, asOf } = synced;
            tell(synced);
            try {
              void saveWalletCheckpoint(kept, { serialized: state.serialize(), night, others, asOf }).catch(() => {
                /* a failed write only makes the next open slower */
              });
            } catch {
              /* serialisation refused; the next sync tries again */
            }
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
      wallet.start(shieldedKeysFor(identity, account)).catch((e: unknown) => {
        if (!numberShown) tell({ name: 'failed', message: describeFailure(e) });
      });
    } catch (e) {
      if (!numberShown) tell({ name: 'failed', message: describeFailure(e) });
    }
  })();

  return () => {
    stopped = true;
    subscription?.unsubscribe();
    void wallet?.stop().catch(() => {
      /* already stopping is fine */
    });
  };
};

/** When the silence gets said out loud, and when the wallet gives up. */
export const QUIET_AFTER_MS = 10_000;
export const GIVE_UP_AFTER_MS = 45_000;

/** Adds a clock to an engine. The SDK's stream never reports a connection that is refused, so after `quietMs` of nothing this says
 * so, and after `giveUpMs` it stops the engine and fails; any other state ends the clock. */
export function withOwnClock(
  engine: BalanceEngine,
  quietMs: number = QUIET_AFTER_MS,
  giveUpMs: number = GIVE_UP_AFTER_MS
): BalanceEngine {
  return (identity, account, onState) => {
    let onlySilence = true;
    let gaveUp = false;
    let quietSaid = false;
    let stopInner: StopBalance = () => undefined;
    const quietTimer = setTimeout(() => {
      if (onlySilence && !gaveUp) {
        quietSaid = true;
        onState({ name: 'connecting', quietMs });
      }
    }, quietMs);
    const giveUpTimer = setTimeout(() => {
      if (!onlySilence || gaveUp) return;
      gaveUp = true;
      stopInner();
      onState({
        name: 'failed',
        message:
          `nothing answered in ${Math.round(giveUpMs / 1000)} seconds — the wallet ` +
          'stopped waiting. The indexer never spoke; the connection is the thing that ' +
          'failed.'
      });
    }, giveUpMs);
    const disarm = (): void => {
      onlySilence = false;
      clearTimeout(quietTimer);
      clearTimeout(giveUpTimer);
    };
    stopInner = engine(identity, account, (state) => {
      if (gaveUp) return;
      if (state.name !== 'connecting') disarm();
      /* Once the silence has been said out loud, a bare "connecting" from
       * the engine must not quietly unsay it. */
      if (state.name === 'connecting' && quietSaid) {
        onState({ name: 'connecting', quietMs });
        return;
      }
      onState(state);
    });
    return () => {
      disarm();
      gaveUp = true;
      stopInner();
    };
  };
}

/** The engine the app runs: checkpoint-first sync, on the wallet's own clock. */
export const startBalance: BalanceEngine = withOwnClock(startBalanceRaw);
