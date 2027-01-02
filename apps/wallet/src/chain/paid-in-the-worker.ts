/** What the worker pays from the wallet that runs: a deposit, a fee from the person's own DUST, NIGHT turned into DUST. */
import { BalanceRefused } from './balance-refused.js';
import { leftBy, type TheDoorOut } from './coins-in-hand.js';
import { payForTheDeposit } from './deposit-paid-here.js';
import { readTheDeposit } from './deposit-read.js';
import { nightTurnedIntoDust } from './dust-registered.js';
import type { NightTurned } from './night-into-dust.js';
import { ownFeePaidAndSent } from './own-fee-paid.js';
import type { Ended } from './own-wallet.js';
import { couldNotOpen } from './paid-from-own-dust.js';
import type { RunningWallet } from './running-wallet.js';
import { liveChain } from './the-live-chain.js';
import { unshieldedKeystoreFor } from './unshielded.js';
import type { AskName, WalletAsks } from './wallet-asks.js';
import type { Answering, AskTheScreen } from './wallet-worker.js';

const doorOf = (ask: AskTheScreen, saveNow: () => Promise<unknown>): TheDoorOut => ({
  leave: async () => {
    await ask('leave', null);
  },
  notLeft: async () => {
    await ask('not-left', null);
  },
  saveNow
});

/** Runs `pay` with the running wallet of an account, and releases that wallet when `pay` has ended. */
export async function paidFrom<T>(
  { wallet, askTheScreen }: Pick<Answering<AskName>, 'wallet' | 'askTheScreen'>,
  account: number,
  pay: (running: RunningWallet, door: TheDoorOut) => Promise<T>
): Promise<T> {
  const running = await wallet(account);
  try {
    return await pay(running, doorOf(askTheScreen, running.saveNow));
  } finally {
    await running.release();
  }
}

/**
 * Pays a deposit and hands the finished bytes to the screen's side. The coins stay set aside until the screen's side
 * says that it did not use them.
 */
export const depositPaid = (
  { account, transaction, vault, company }: WalletAsks['deposit']['ask'],
  by: Answering<'deposit'>
): Promise<null> =>
  paidFrom(by, account, async ({ facade, untilRead, send }, door) => {
    /* Read again on this side, so that what is paid is what this side understood. */
    const { tx, takes } = readTheDeposit(await import('@midnightntwrk/ledger-v9'), transaction, {
      vault,
      account: company
    });
    const keystore = unshieldedKeystoreFor(by.identity, account);
    const { finished, coins } = await payForTheDeposit(
      {
        facade: async () => facade,
        untilRead,
        signSegment: () => keystore.signDataAsync,
        ownPublicAddress: () => String(keystore.getAddress()),
        inHand: send
      },
      tx,
      takes
    );
    await leftBy(coins, door).catch(async (cause: unknown) => {
      console.warn('A deposit was made ready and not handed over.', cause);
      await coins.giveBack();
      throw new BalanceRefused('you stopped, so this wallet added nothing. Nothing has been paid.');
    });
    const isUsed = await by.askTheScreen('finished', finished).catch(() => {
      /* If the screen's side ended without answering, it may have used them, so they count as used. */
      return true;
    });
    if (isUsed) coins.over();
    else await coins.giveBack();
    return null;
  });

export const ownFeePaid = (
  { account, finished, mine, isShown, isSubmittedElsewhere }: WalletAsks['own-fee']['ask'],
  by: Answering<'own-fee'>
): Promise<Ended> =>
  paidFrom(
    { ...by, wallet: (one) => by.wallet(one).catch(couldNotOpen) },
    account,
    ({ facade, untilRead, send, refused }, door) =>
      ownFeePaidAndSent(
        {
          facade: async () => facade,
          untilRead,
          signSegment: () => unshieldedKeystoreFor(by.identity, account).signDataAsync,
          inHand: send,
          refused,
          chain: liveChain
        },
        finished,
        mine,
        {
          ...door,
          stillWanted: () => true,
          ...(isShown && { confirm: (fee) => by.askTheScreen('fee', fee) }),
          ...(isSubmittedElsewhere && { submit: (paid) => by.askTheScreen('submit', paid) })
        }
      )
  );

export const nightTurned = (
  { account }: WalletAsks['night-into-dust']['ask'],
  by: Answering<'night-into-dust'>
): Promise<NightTurned> =>
  paidFrom(by, account, ({ facade, untilRead, send }, door) => {
    const keystore = unshieldedKeystoreFor(by.identity, account);
    return nightTurnedIntoDust(
      {
        ...door,
        facade: async () => facade,
        untilRead,
        owner: () => ({ verifyingKey: keystore.getPublicKey(), sign: keystore.signDataAsync }),
        inHand: send,
        chain: liveChain
      },
      () => true
    );
  });
