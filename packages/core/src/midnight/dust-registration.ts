/** Registers a wallet's own NIGHT, so that it generates the DUST fees are paid in. It moves no money. */
import { isInsufficientDustForFeeError, type WalletFacade } from '@midnightntwrk/wallet-sdk';

import { NIGHT } from '../core/assets.js';

type RegisterArguments = Parameters<WalletFacade['registerNightUtxosForDustGeneration']>;
type NightCoin = RegisterArguments[0][number];
type UnprovenRegistration = Awaited<ReturnType<WalletFacade['registerNightUtxosForDustGeneration']>>;
type SyncedState = Awaited<ReturnType<WalletFacade['waitForSyncedState']>>;

/** The wallet a registration is built, proved and sent through. */
export type DustRegistrationWallet = Pick<
  WalletFacade,
  'waitForSyncedState' | 'calculateTransactionFee' | 'waitForGeneratedDust' | 'registerNightUtxosForDustGeneration'
>;

/** Who owns the NIGHT: its verifying key, and what signs the registration with the matching secret. */
export interface NightOwner {
  readonly verifyingKey: RegisterArguments[1];
  readonly sign: RegisterArguments[2];
}

export interface DustRegistrationOptions {
  /**
   * What to do when the NIGHT has not yet made enough DUST for the fee. `'refuse'` throws the wallet SDK's own error,
   * which says when it will have enough; without it, the registration waits for that DUST and is then made.
   */
  readonly whenTooEarly?: 'refuse';
  /** How long to wait for the generated DUST to cover the fee, in ms. Absent, the wallet's own limit applies. */
  readonly waitMs?: number;
  /**
   * Proves and sends the signed registration and returns its transaction id. It is required because wallets differ in
   * how they release the NIGHT coins they booked when a send fails.
   */
  readonly send: (registration: UnprovenRegistration) => Promise<string>;
  /**
   * Waits for the two things a registration reads, the NIGHT coins and the DUST address. Without it, the whole wallet
   * is waited for, its private side included.
   */
  readonly synced?: () => Promise<Pick<SyncedState, 'unshielded' | 'dust'>>;
}

/** What was registered: nothing, when every NIGHT coin already was; otherwise how many coins, the fee, and the transaction. */
export type DustRegistration =
  { readonly registered: 0 } | { readonly registered: number; readonly fee: bigint; readonly transaction: string };

/** Whether a coin is NIGHT, the one token whose coins make DUST. */
export const isNight = (coin: { readonly utxo: { readonly type: string } }): boolean =>
  coin.utxo.type.toLowerCase() === NIGHT;

/** The wallet's NIGHT coins not yet registered, read off a synced state. Other tokens are never registered. */
export const unregisteredNight = (coins: readonly NightCoin[]): NightCoin[] =>
  coins.filter((coin) => isNight(coin) && !coin.meta.registeredForDustGeneration);

/**
 * Registers every NIGHT coin of this wallet not yet registered, its fee paid from the DUST that NIGHT has already made.
 *
 * @returns `{ registered: 0 }` when there is nothing to register.
 * @throws InsufficientDustForFeeError when that DUST does not cover the fee yet and the caller asked not to wait, or
 *   when no wait would cover it.
 */
export async function registerNightForDust(
  wallet: DustRegistrationWallet,
  owner: NightOwner,
  options: DustRegistrationOptions
): Promise<DustRegistration> {
  const synced = options.synced ? await options.synced() : await wallet.waitForSyncedState();
  const coins = unregisteredNight(synced.unshielded.availableCoins);
  if (coins.length === 0) return { registered: 0 };

  const register = () =>
    wallet.registerNightUtxosForDustGeneration(coins, owner.verifyingKey, owner.sign, synced.dust.address);
  const registration = await register().catch(async (e: unknown) => {
    if (options.whenTooEarly === 'refuse' || !isInsufficientDustForFeeError(e) || e.estimate._tag !== 'Reachable')
      throw e;
    const limit = options.waitMs === undefined ? undefined : { timeoutMs: options.waitMs };
    await wallet.waitForGeneratedDust(coins, e.fee, limit);
    return register();
  });
  const fee = await wallet.calculateTransactionFee(registration.transaction);
  return { registered: coins.length, fee, transaction: await options.send(registration) };
}
