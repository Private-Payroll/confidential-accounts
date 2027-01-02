/**
 * The messages that choose, build and check a payment out of a vault, or a merge of its notes: as they are sent to the
 * vault worker, and as callers of its client use them.
 */
import type {
  PrivatePaymentOnTheWire,
  PrivatePaymentOrderOnTheWire
} from 'vaults-core/midnight/private-payment-wire.js';
import type { PaymentsFitAnswer } from 'vaults-core/midnight/vault-notes.js';

import { proofServerFailureOf } from './proof-server-failed.js';
import type { EventOnTheWire, NoteOnTheWire, PaymentConfirmation } from './vault-builder.js';
import type { askOver } from './vault-worker-ask.js';
import type { Answered, CreatingTransactionAnswer, PayoutChainOnTheWire } from './vault-worker-wire.js';

/** The proof server a payment is proved at, named by its address; an ask that names none is proved on this device. */
export interface ProverNamed {
  readonly at: string;
}

/** Whether a run's line is paid and the commitments of the notes the vault holds, both as one block has them. */
export interface LineAtABlock {
  readonly paid: boolean;
  readonly notes: readonly string[];
}

type OrderOnTheWire = Omit<PrivatePaymentOrderOnTheWire, 'payments'>;

export type PayoutAsk =
  | {
      id: number;
      network: string;
      ask: 'notes-for-payment';
      notes: readonly NoteOnTheWire[];
      token: string;
      amount: string;
    }
  | {
      id: number;
      network: string;
      ask: 'payments-fit';
      notes: readonly NoteOnTheWire[];
      payments: readonly { token: string; amount: string }[];
    }
  | {
      id: number;
      network: string;
      ask: 'after-payment';
      notes: readonly NoteOnTheWire[];
      spent: string;
      further?: readonly string[];
      amount: string;
      change: NoteOnTheWire | null;
      createdIn: string | null;
    }
  | {
      id: number;
      network: string;
      ask: 'confirm-payment';
      vault: string;
      transactionHash: string;
      change: NoteOnTheWire | null;
      events: readonly EventOnTheWire[];
      merge?: true;
    }
  | {
      id: number;
      network: string;
      ask: 'payout';
      vault: string;
      account: string;
      order: OrderOnTheWire;
      payment: PrivatePaymentOnTheWire;
      note: NoteOnTheWire;
      events: readonly EventOnTheWire[];
      /** The further notes the payment draws on, in place order, each with the events of the transaction that created it. */
      further?: readonly { readonly note: NoteOnTheWire; readonly events: readonly EventOnTheWire[] }[];
      chain: PayoutChainOnTheWire;
      /** The vault's current nonce secret, opened on this device, for this one payment. */
      secret: string;
      prover?: ProverNamed;
    }
  | {
      id: number;
      network: string;
      ask: 'merge';
      vault: string;
      notes: readonly { readonly note: NoteOnTheWire; readonly events: readonly EventOnTheWire[] }[];
      chain: PayoutChainOnTheWire;
      /** The vault's current nonce secret, opened on this device, for this one merge. */
      secret: string;
    }
  | {
      id: number;
      network: string;
      ask: 'payout-publicly';
      vault: string;
      account: string;
      order: OrderOnTheWire;
      payment: PrivatePaymentOnTheWire;
      chain: PayoutChainOnTheWire;
      prover?: ProverNamed;
    }
  /* Read off both contracts' states at one block, by each contract's own functions. */
  | { id: number; network: string; ask: 'line-at-a-block'; vaultState: string; accountState: string; leaf: string };

export type PayoutAnswer =
  | Answered<'notes-for-payment', { notes: NoteOnTheWire[] }>
  | Answered<'payments-fit', { answer: PaymentsFitAnswer }>
  | Answered<'after-payment', { notes: NoteOnTheWire[] }>
  | Answered<'confirm-payment', { confirmation: PaymentConfirmation }>
  | Answered<'payout', { tx: string; spent: string; change: NoteOnTheWire | null }>
  | Answered<'merge', { tx: string; spent: string[]; kept: NoteOnTheWire }>
  | Answered<'payout-publicly', { tx: string }>
  | Answered<'line-at-a-block', LineAtABlock>;

/** What the ask `A` is made with, beside its number and network. */
type AskedWith<A extends PayoutAsk['ask']> = Omit<Extract<PayoutAsk, { ask: A }>, 'id' | 'network' | 'ask'>;

/** The part of the vault worker's client that pays out of a vault. */
export interface PayoutBuilder {
  /** The notes a payment spends, in place order, by the one choice every payment makes; refuses with what the pool holds. */
  notesForPayment(input: AskedWith<'notes-for-payment'>): Promise<NoteOnTheWire[]>;
  /**
   * Whether the notes can make every payment in turn: `fits`, or `does-not-fit`
   * naming the first they cannot. Refuses only when it could not ask.
   */
  paymentsFit(input: AskedWith<'payments-fit'>): Promise<PaymentsFitAnswer>;
  /** The pool after a payment landed: `spent` and every `further` note gone, the change added. */
  afterPayment(input: AskedWith<'after-payment'>): Promise<NoteOnTheWire[]>;
  /** What this payment's own events say about it; with `merge`, what a merge's own events say about it. */
  confirmPayment(input: AskedWith<'confirm-payment'>): Promise<PaymentConfirmation>;
  /** Which transaction created the note with this commitment, as these events of the named transaction say. */
  creatingTransaction(input: {
    vault: string;
    commitment: string;
    transactionHash: string;
    events: readonly EventOnTheWire[];
  }): Promise<CreatingTransactionAnswer>;
  /**
   * One person's private payment, built and proved here or at `prover`. `stop` ends the worker, and with it every request
   * to that server; so does the server's own failure.
   */
  payout(
    input: AskedWith<'payout'>,
    stop?: AbortSignal
  ): Promise<{ tx: string; spent: string; change: NoteOnTheWire | null }>;
  /** A merge of two to four of the vault's notes into one, built and proved; answers the notes spent and the coin kept. */
  mergeNotes(input: AskedWith<'merge'>): Promise<{ tx: string; spent: string[]; kept: NoteOnTheWire }>;
  /** A public payment out of the vault, built and proved as `payout` is: no note, no change. */
  payoutPublicly(input: AskedWith<'payout-publicly'>, stop?: AbortSignal): Promise<{ tx: string }>;
  /** Whether the account records the line `leaf` as paid, and the notes the vault holds, off both states of one block. */
  lineAtABlock(input: AskedWith<'line-at-a-block'>): Promise<LineAtABlock>;
}

type Asked = Pick<ReturnType<typeof askOver>, 'ask' | 'stop'>;

/** An ask that may go to a proof server: a worker whose server failed, or that is told to stop, is ended with its requests. */
const askedOfAServer =
  ({ stop: endTheWorker }: Asked, prover: ProverNamed | undefined, stop: AbortSignal | undefined) =>
  async <T>(ask: () => Promise<T>): Promise<T> => {
    if (prover === undefined) return ask();
    stop?.throwIfAborted();
    const settled = new AbortController();
    stop?.addEventListener('abort', endTheWorker, { once: true, signal: settled.signal });
    try {
      return await ask();
    } catch (e) {
      if (proofServerFailureOf(e) !== null) endTheWorker();
      throw e;
    } finally {
      settled.abort();
    }
  };

/** Each payout ask through the one `ask`. */
export const payoutsAskedOver = ({ ask, stop: endTheWorker }: Asked): PayoutBuilder => ({
  notesForPayment: async (input) => (await ask({ ask: 'notes-for-payment', ...input })).notes,
  paymentsFit: async (input) => (await ask({ ask: 'payments-fit', ...input })).answer,
  afterPayment: async (input) => (await ask({ ask: 'after-payment', ...input })).notes,
  confirmPayment: async (input) => (await ask({ ask: 'confirm-payment', ...input })).confirmation,
  creatingTransaction: async (input) => (await ask({ ask: 'creating-transaction', ...input })).answer,
  payout: async (input, stop) => {
    const a = await askedOfAServer(
      { ask, stop: endTheWorker },
      input.prover,
      stop
    )(() => ask({ ask: 'payout', ...input }));
    return { tx: a.tx, spent: a.spent, change: a.change };
  },
  mergeNotes: async (input) => {
    const a = await ask({ ask: 'merge', ...input });
    return { tx: a.tx, spent: a.spent, kept: a.kept };
  },
  payoutPublicly: async (input, stop) => {
    const asked = askedOfAServer({ ask, stop: endTheWorker }, input.prover, stop);
    return { tx: (await asked(() => ask({ ask: 'payout-publicly', ...input }))).tx };
  },
  lineAtABlock: async (input) => {
    const { paid, notes } = await ask({ ask: 'line-at-a-block', ...input });
    return { paid, notes };
  }
});
