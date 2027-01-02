/** What crosses between the screen and the wallet's worker: the asks, the questions back, and the messages that carry them. */
import type { MoneyKeys } from 'midnight-identity/keys/derivation';
import type { SavedStateKey } from 'midnight-identity/store';

import type {
  AskedOfTheRow,
  ConversionAnswer,
  ConversionAsk,
  RowAnswer
} from '../actions/converter/conversion-asked.js';
import type { CrossedError } from './errors-across.js';
import type { NightTurned } from './night-into-dust.js';
import type { AskedAbout, Ended, TakenElsewhere } from './own-wallet.js';
import type { PublicKeys } from './public-address.js';
import type { RehearsalScenario } from './rehearsal.js';
import type { SendState } from './send.js';
import type { AtThePress, OpenSends, Payment, PendingOutcome, SendAsked, SendDraft } from './send-record.js';
import type { WalletPart } from './wallet-parts.js';

/** One part of an account's wallet as it stands: what it holds, and how far it has read. */
export interface PartRead {
  /** By token, each in its own smallest unit; DUST's own balance is under the empty name. */
  readonly balances: Readonly<Record<string, bigint>>;
  /**
   * When this part was last known to have read everything the chain had for it, in milliseconds since the epoch; null
   * if never. This is the only place that says how fresh it is.
   */
  readonly asOf: number | null;
  readonly connected: boolean;
  /** Whether it has read all that it was last told of. It stays true if reading fails after that. */
  readonly complete: boolean;
  readonly applied: bigint;
  readonly highest: bigint;
  /** Whether it is being read from the chain again because its saved state could not be used. */
  readonly again: boolean;
}

/** What one part of an account held when it was last saved. */
export interface SavedFigure {
  readonly balances: PartRead['balances'];
  readonly asOf: number;
}
/** What the two kinds of money of an account were last saved with; null for one that was never read to its end. */
export interface SavedFigures {
  readonly shielded: SavedFigure | null;
  readonly unshielded: SavedFigure | null;
}

/** What can be asked of the worker, what it says while it answers, and its answer. */
export interface WalletAsks {
  /** One part's balances and progress, at most four times a second, until the asker lets go or the wallet is closed. */
  readonly balances: {
    readonly ask: { readonly account: number; readonly part: WalletPart };
    readonly news: PartRead;
    readonly answer: null;
  };
  /** What an account was last saved with, read from this browser alone; null when nothing is saved. It is
   * asked with public keys, so that no money key of an account that is only listed reaches the worker. */
  readonly saved: {
    readonly ask: { readonly account: number; readonly keys: PublicKeys };
    readonly news: never;
    readonly answer: SavedFigures | null;
  };
  /** Makes and sends one payment. With `pretend`, it is made on a pretend chain of that name, where no money moves. */
  readonly send: {
    readonly ask: {
      readonly account: number;
      readonly recipientBech32: string;
      readonly stars: bigint;
      readonly pretend?: { readonly name: string; readonly scenario: RehearsalScenario };
    };
    readonly news: SendState;
    readonly answer: null;
  };
  /** What became of an account's payments that left, told at each look until the asker lets go. */
  readonly 'sends-followed': {
    readonly ask: {
      readonly account: number;
      /**
       * `isEnded`: the person was already told an end that did not come from the chain, so from now on only the chain's
       * own end is reported.
       */
      readonly sends: readonly (SendAsked & { readonly isEnded: boolean })[];
    };
    readonly news: { readonly key: string; readonly outcome: PendingOutcome };
    readonly answer: null;
  };
  /** The person has checked a payment that is not confirmed: the chain is asked once more. Null when it did not say. */
  readonly 'look-once-more': {
    readonly ask: SendAsked;
    readonly news: never;
    readonly answer: PendingOutcome | null;
  };
  /** A deposit this wallet built, paid from its coins: finished, and handed to the screen's side as `finished`. */
  readonly deposit: {
    readonly ask: {
      readonly account: number;
      /** The proven transaction, as base64, and the vault and the company's account it was shown to go into. */
      readonly transaction: string;
      readonly vault: string;
      readonly company: string;
    };
    readonly news: never;
    readonly answer: null;
  };
  /** The network fee of a finished transaction, paid from the person's own DUST, and the transaction sent. */
  readonly 'own-fee': {
    readonly ask: {
      readonly account: number;
      readonly finished: string;
      readonly mine: AskedAbout;
      /** Whether the person is still to be shown the fee. */
      readonly isShown: boolean;
      /** Whether somebody else is asked to submit it first. */
      readonly isSubmittedElsewhere: boolean;
    };
    readonly news: never;
    readonly answer: Ended;
  };
  /** A call finished and paid for elsewhere, whose bytes are the answer to `leave`. */
  readonly 'finished-call': {
    readonly ask: { readonly mine: AskedAbout };
    readonly news: never;
    readonly answer: Ended;
  };
  /** A public token turned into a private one or back, from its kept request to its landing; or a look at one sent before. */
  readonly conversion: {
    readonly ask: ConversionAsk;
    readonly news: never;
    readonly answer: ConversionAnswer;
  };
  /** Every NIGHT coin of an account that makes no DUST yet, registered to make it. */
  readonly 'night-into-dust': {
    readonly ask: { readonly account: number };
    readonly news: never;
    readonly answer: NightTurned;
  };
}

/** What the worker asks back while it answers. */
export interface WalletQuestions {
  /** The records here of the same payment. */
  readonly 'at-the-press': { readonly asks: Payment; readonly answer: AtThePress };
  /**
   * Asks whether this may leave now. The screen's side records it, saying yes in the same step as its last check.
   * `asks` is null where that side knows what it is; the answer holds the bytes where the worker lacks them.
   */
  readonly leave: { readonly asks: ToLeave | null; readonly answer: string | null };
  /** Whether the person pays this much DUST, in SPECKs, for the fee. */
  readonly fee: { readonly asks: bigint; readonly answer: boolean };
  /** The record of the conversion under way. It is written before the wallet is asked to pay. */
  readonly 'conversion-row': { readonly asks: AskedOfTheRow; readonly answer: RowAnswer };
  /** Finished bytes somebody else is asked to submit. */
  readonly submit: { readonly asks: string; readonly answer: TakenElsewhere };
  /** Finished bytes the screen's side now holds; answered false once it did not use them. */
  readonly finished: { readonly asks: string; readonly answer: boolean };
  /** The transaction did not leave after the yes, so its record is to be taken back. */
  readonly 'not-left': { readonly asks: null; readonly answer: null };
  /** The payment with this key left, but the wallet could not be saved with its coins set aside. */
  readonly 'left-unsaved': { readonly asks: string; readonly answer: null };
  /** How a payment that left has ended, to be kept on its record. */
  readonly 'keep-outcome': {
    readonly asks: { readonly key: string; readonly outcome: PendingOutcome };
    readonly answer: null;
  };
}

/** What is about to leave. */
export interface ToLeave {
  readonly draft: SendDraft;
  /** The records of the same payment that were here when it was pressed. */
  readonly before: AtThePress;
}

export type AskName = keyof WalletAsks;
export type QuestionName = keyof WalletQuestions;

/** What the person or the screen says of an ask under way: `let-go` wants no more of its news. */
export type Word = 'confirm' | 'cancel' | 'let-go';

export type AskOf<K extends AskName> = {
  [Name in K]: {
    readonly kind: 'ask';
    readonly id: number;
    readonly ask: Name;
    readonly what: WalletAsks[Name]['ask'];
  };
}[K];

/** Each reply carries its question's own number, so that a yes to one question is never taken for another. */
export type QuestionOf<Q extends QuestionName> = {
  [Name in Q]: {
    readonly kind: 'question';
    readonly id: number;
    readonly question: number;
    readonly name: Name;
    readonly asks: WalletQuestions[Name]['asks'];
  };
}[Q];

/** What the screen's side posts. */
export type ToTheWorker =
  /** Once, first: whose wallet this is, and the one key that opens its saved states. */
  | {
      readonly kind: 'open';
      readonly walletId: string;
      readonly network: string;
      readonly savedStateKey: SavedStateKey;
    }
  /** Once for an account, before the first ask that runs its wallet. */
  | { readonly kind: 'account'; readonly account: number; readonly money: MoneyKeys }
  /** Whenever it changes, and first of all: where the payments still open left from. */
  | { readonly kind: 'open-sends'; readonly from: OpenSends }
  | AskOf<AskName>
  | { readonly kind: 'said'; readonly id: number; readonly word: Word }
  | {
      readonly kind: 'reply';
      readonly question: number;
      readonly answer: WalletQuestions[QuestionName]['answer'];
    }
  | { readonly kind: 'refused'; readonly question: number; readonly error: CrossedError }
  | { readonly kind: 'end-pretend'; readonly name: string }
  | { readonly kind: 'stop' };

/** What the worker posts. A question's name and what it asks stand together in `QuestionOf`. */
export type FromTheWorker =
  | { readonly kind: 'ready' }
  | { readonly kind: 'news'; readonly id: number; readonly news: WalletAsks[AskName]['news'] }
  | { readonly kind: 'answer'; readonly id: number; readonly answer: WalletAsks[AskName]['answer'] }
  | QuestionOf<QuestionName>
  | { readonly kind: 'failed'; readonly id: number; readonly error: CrossedError }
  | { readonly kind: 'stopped' };
