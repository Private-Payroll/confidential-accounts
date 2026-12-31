/** The person's own wallet as the actions pay with it: each act is run by the wallet's worker. */
import type { Identity } from 'midnight-identity/keys/derivation';

import type { LedgerForBalancing } from './deposit-read.js';
import type { OwnWalletDoors } from './own-wallet.js';
import { liveChain } from './the-live-chain.js';
import { theWalletsWorker } from './the-wallets-worker.js';
import { toldAsADeposit, toldAsAFee } from './told-as-before.js';

const ledger = () => import('@midnightntwrk/ledger-v9');

/** A deposit's finished bytes, and what is to be said once it is known whether they were used. */
export interface PaidDeposit {
  readonly finished: string;
  /** Its coins stay set aside when the bytes were handed to anyone, and are given back when they never were. */
  readonly end: (used: boolean) => void;
}

/** The paying account's coins, as a deposit takes them. */
export interface DepositPayer {
  readonly ledger: () => Promise<LedgerForBalancing>;
  /**
   * Pays a deposit this wallet built, into the vault and the company's account named, and answers its finished bytes.
   *
   * @throws BalanceRefused when nothing was paid.
   */
  readonly pay: (
    deposit: { readonly transaction: string; readonly vault: string; readonly company: string },
    stillWanted: () => boolean
  ) => Promise<PaidDeposit>;
}

export const depositPayer = (identity: Identity, account: number): DepositPayer => ({
  ledger,
  pay: (deposit, stillWanted) =>
    new Promise((resolve, reject) => {
      theWalletsWorker(identity)
        .ask(
          'deposit',
          { account, ...deposit },
          {
            stillWanted,
            questions: {
              leave: async () => null,
              'not-left': async () => null,
              finished: (finished) =>
                new Promise((answer) => {
                  resolve({ finished, end: answer });
                })
            }
          }
        )
        .answer.catch(toldAsADeposit)
        .catch(reject);
    })
});

export const ownWalletHere = (identity: Identity, account: number): OwnWalletDoors => ({
  ledger,
  fee: (finished, mine, { stillWanted, confirm, handedOver, notHandedOver, submit }) =>
    theWalletsWorker(identity)
      .ask(
        'own-fee',
        { account, finished, mine, isShown: confirm !== undefined, isSubmittedElsewhere: submit !== undefined },
        {
          stillWanted,
          questions: {
            ...(confirm !== undefined && { fee: confirm }),
            ...(submit !== undefined && { submit }),
            leave: async () => {
              handedOver();
              return null;
            },
            'not-left': async () => {
              notHandedOver?.();
              return null;
            }
          }
        }
      )
      .answer.catch(toldAsAFee),
  node: (mine, paid) =>
    theWalletsWorker(identity)
      .ask('finished-call', { mine }, { questions: { leave: paid } })
      .answer.catch(toldAsAFee),
  chain: liveChain
});
