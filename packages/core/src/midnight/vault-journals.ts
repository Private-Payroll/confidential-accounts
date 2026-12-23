/**
 * Where a vault payment or deposit writes down what it is about to spend or create before the money moves, so a
 * service that stops part way can tell on its next start what may have reached the chain.
 */
import type { VaultCoin } from './vault-coins.js';

type JournalledCoin = Readonly<VaultCoin>;

/**
 * What a private payment writes down before its money moves: every note it spends and the amount leaving them. The
 * change's value exists nowhere else until the pool is written, and a line for a call that never landed is harmless.
 */
export interface PaymentAttempt {
  /** The note the step spends first, exactly as the pool holds it. */
  readonly spent: JournalledCoin;
  /** Every further note the step spends, in place order; absent or empty when it spends one note. */
  readonly further?: readonly JournalledCoin[];
  /** A payment, a batch or a merge; absent on a line written before steps took several notes, which is a payment. */
  readonly step?: 'payment' | 'batch' | 'merge';
  /** A payment's amount, a batch's total, nothing for a merge: the coin kept is worth the rest. */
  readonly amount: bigint;
  /** When, so two lines for one note can be told apart. */
  readonly attemptedAt: string;
}

/**
 * Where a payment's attempts are kept, in whatever sealed store holds the pool.
 * @throws from `record` when the line cannot be written, and then nothing is proved or paid.
 */
export interface PaymentJournal {
  record(vaultAddress: string, attempt: PaymentAttempt): Promise<void>;
}

/** The payment journal a ledger has when it is given none: it refuses a private payment by name, before proving. */
export const noPaymentJournal = (): PaymentJournal => ({
  record: () =>
    Promise.reject(
      new Error(
        'a private payment writes down the note it is about to spend and the amount before the money moves, and ' +
          'this ledger was given nowhere to write it. Nothing is proved or paid. Construct the ledger with a ' +
          'payment journal, the sealed one the payment door keeps beside the pool, and pay again.'
      )
    )
});

/** What a private deposit writes down before its money moves: the coin it is about to create, whole. */
export interface DepositAttempt {
  readonly coin: JournalledCoin;
  /** When, so two lines for one coin can be told apart. */
  readonly attemptedAt: string;
}

/**
 * Where a deposit's coin is filed before the call, so the deposit page can show a deposit on its way.
 * @throws from `file` when the line cannot be written, and then nothing is proved or deposited.
 */
export interface DepositJournal {
  file(vaultAddress: string, coin: JournalledCoin, attemptedAt: string): Promise<DepositAttempt>;
}

/** The deposit journal a ledger has when it is given none: it refuses a private deposit by name, before proving. */
export const noDepositJournal = (): DepositJournal => ({
  file: () =>
    Promise.reject(
      new Error(
        'a private deposit writes down the coin it is about to create before the money moves, and this ledger was ' +
          'given nowhere to write it. Nothing is proved or deposited. Construct the ledger with a deposit journal, ' +
          'the sealed one the deposit door keeps beside the pool, and deposit again.'
      )
    )
});
