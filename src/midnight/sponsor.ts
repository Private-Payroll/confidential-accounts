/**
 * The fee payer: it pays the DUST fee of transactions other people built, balanced and signed, by balancing the DUST
 * leg only and submitting.
 */
import { type FinalizedTx, WalletTransaction } from '@midnightntwrk/wallet-sdk';
import { classifySubmissionFailure, SubmissionFailure } from '@midnightntwrk/wallet-sdk/capabilities/submission';
import { isAwaiting, type LifecycleEntry, type WalletFacade } from '@midnightntwrk/wallet-sdk/facade';
import { Predicate } from 'effect';

import { NothingWasSent, saysNothingWasSent } from '../core/jobs.js';
import type { TxRef } from '../core/ledger.js';
import { messageOf } from '../core/what-was-thrown.js';
import { dustSpentBy, type FeeCeiling, FeeRefused, refusalForCommitted, refusalForExpected } from './fee-ceiling.js';
import type { FeeSponsor } from './ledger.js';
import type { SponsoredFeeSink } from './sponsored-fees.js';
import { type Booking, CUSTOMER_TOKEN_KINDS, SPONSOR_TOKEN_KINDS } from './wallet.js';
import { causesOf, submissionRejectionOf } from './wallet-sdk-failure.js';

/** The codes a fee payer's refusal carries beside its words, so a page can say why in its own words. */
export type FeeAnswerCode = 'fee-not-paid' | 'network-refused';

/** No fee was paid and nothing was sent: the fee payer could not pay this one now. The step can be tried again. */
export class FeeNotPaid extends NothingWasSent {
  readonly code: FeeAnswerCode = 'fee-not-paid';
  /**
   * @param message What the person is told.
   * @param cause What the operator reads: the failure or the numbers behind it.
   */
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'FeeNotPaid';
    if (cause !== undefined) this.cause = cause;
  }
}

/** The network did not take the transaction in, so it cannot land. */
export class NetworkRefused extends NothingWasSent {
  readonly code: FeeAnswerCode = 'network-refused';
  /**
   * @param message What the person is told.
   * @param cause What the operator reads: the network's own answer.
   */
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'NetworkRefused';
    if (cause !== undefined) this.cause = cause;
  }
}

/** The transaction was handed to the network once already, so it was not sent again; the first may have landed. */
export class AlreadyHandedIn extends Error {
  constructor() {
    super(
      'this step was already sent to the network once, so it was not sent again. ' +
        'It may have gone through: check whether it did before trying again.'
    );
    this.name = 'AlreadyHandedIn';
  }
}

/** The fee payer's code on an error that says nothing was sent, or null for any other error. */
export const feeAnswerCodeOf = (e: unknown): FeeAnswerCode | null => {
  if (!saysNothingWasSent(e) || typeof e !== 'object' || e === null || !('code' in e)) return null;
  return e.code === 'fee-not-paid' || e.code === 'network-refused' ? e.code : null;
};

/** The node's code for a DUST spend proof that does not verify against the network's DUST state. */
const DUST_SPEND_PROOF_REFUSED = 170;
/** The node's codes for an intent the chain may already hold: such a refusal is never read as nothing sent. */
const INTENT_ALREADY_ON_CHAIN = 244;
const INTENT_ALREADY_EXISTS = 230;

/** The network's refusal of a transaction it did not take in: the node's custom code, when it gave one, and its words. */
export interface PoolRefusal {
  readonly custom: number | null;
  readonly text: string;
}

/** A JSON-RPC answer from the node: a numeric code and its words. */
const isNodeAnswer = (x: unknown): x is { code: number; message: string } =>
  Predicate.hasProperty(x, 'code') &&
  typeof x.code === 'number' &&
  Predicate.hasProperty(x, 'message') &&
  typeof x.message === 'string';

/** The node's custom code in a refusal's data; the wallet SDK gives it no typed field. */
const customCodeOf = (data: unknown): number | null => {
  const m = typeof data === 'string' ? /^Custom error: (\d+)$/u.exec(data.trim()) : null;
  return m ? Number(m[1]) : null;
};

/**
 * The network's refusal, read from the error a submission threw, or null when a block may hold the transaction.
 *
 * @param e What the submission rejected with.
 * @returns The refusal when the wallet SDK finds the transaction in no block and the chain does not already hold its
 *   intent; otherwise null.
 */
export function poolRefusalOf(e: unknown): PoolRefusal | null {
  const rejection = submissionRejectionOf(e);
  if (SubmissionFailure.$is('Undetermined')(classifySubmissionFailure(rejection))) return null;
  const answer = causesOf(rejection).find(isNodeAnswer);
  const custom = answer && Predicate.hasProperty(answer, 'data') ? customCodeOf(answer.data) : null;
  if (custom === INTENT_ALREADY_ON_CHAIN || custom === INTENT_ALREADY_EXISTS) return null;
  return { custom, text: messageOf(answer ?? rejection).slice(0, 240) };
}

/* The wallet SDK's tags for DUST trees at no recent block and a wallet holding no keys; it exports neither as a check. */
const STUCK_TAGS = [
  'DustTreesNotAtBlock',
  '@midnightntwrk/wallet-sdk-runtime/abstractions/StartMaterial/MissingStartAuxError'
] as const;

/** Whether a balancing failed for one of the two reasons a rebuilt wallet clears. */
const dustWalletStuck = (e: unknown): boolean =>
  causesOf(submissionRejectionOf(e)).some((c) => STUCK_TAGS.some((tag) => Predicate.isTagged(c, tag)));

/** A DUST wallet's sync progress, as the wallet library reports it. */
interface DustProgress {
  readonly highestIndex?: bigint | number;
  isStrictlyComplete(): boolean;
}

const isDustProgress = (p: unknown): p is DustProgress =>
  typeof p === 'object' &&
  p !== null &&
  'isStrictlyComplete' in p &&
  typeof p.isStrictlyComplete === 'function' &&
  (!('highestIndex' in p) || ['bigint', 'number', 'undefined'].includes(typeof p.highestIndex));

/**
 * The block height a DUST view covers: the height its last finished pass recorded, while it reports itself complete.
 *
 * @param progress The DUST wallet's sync progress.
 * @returns The height, or null for a view catching up, disconnected, never synced or unreadable.
 */
export const dustViewHeight = (progress: unknown): bigint | null => {
  try {
    if (!isDustProgress(progress) || !progress.isStrictlyComplete()) return null;
    const height = BigInt(progress.highestIndex ?? 0);
    return height > 0n ? height : null;
  } catch {
    /* Every caller reads no height as a view that has not caught up. */
    return null;
  }
};

/** Whether a view covering `covered` (from dustViewHeight) has reached block `height`. */
export const dustViewCovers = (covered: bigint | null, height: bigint): boolean =>
  covered !== null && covered >= height;

/** The fee payer's own view of the network's DUST, one per wallet and shared by every fee payer built over it. */
export interface FeePayerView {
  /** The block height this wallet's DUST view covers (`dustViewHeight`), or null while it covers none. */
  applied(): bigint | null;
  /** The height of the newest block the indexer holds, read now. Throws when the indexer does not answer. */
  tip(): Promise<bigint>;
  /** Whether this wallet's own history shows its DUST side of the transaction with this hash. */
  shows(transactionHash: string): Promise<boolean>;
  /** What an operator needs to read a refusal: applied of tip, coins free and booked, the balance. */
  numbers(): string;
  /** Where a refusal and a refused spend proof are written down for the operator. */
  note(line: string): void;
  /** The hash of the last payment the network accepted from this wallet and the view has not shown yet. */
  lastAccepted: string | null;
  /** The time of the newest finalized block in milliseconds, which a deadline is held to; absent, none can be judged. */
  chainTime?(): Promise<number>;
}

/** Where the fee payer's wallet is held, when something can build it again. */
export interface SponsorWalletHeld {
  /** A wallet built again since the last payment, handed over between two payments; null when there is none. */
  next(): SponsorWallet | null;
  /** Starts building the fee payer's wallet again, in the background, because the sponsor found it stuck or failing. */
  recover(why: string): void;
}

/** How long a fee waits for the view, how long one write may run, and the clock it waits by. */
export interface ViewTiming {
  readonly waitMs: number;
  readonly pollMs: number;
  /** How long one write may run before the lane counts it as overdue and refuses every write queued behind it. */
  readonly writeLimitMs: number;
  /** The time kept back, within that limit, for a second balance, proof and hand-in after a refused spend proof. */
  readonly sendReserveMs: number;
  now(): number;
  sleep(ms: number): Promise<void>;
}

/** The fee payer's timing; the write limit is the lane's own (four of the slowest writes and the waits between them). */
export const VIEW_TIMING: ViewTiming = {
  waitMs: 45_000,
  pollMs: 1_000,
  writeLimitMs: 4 * 34_700 + 5_000 + 10_000 + 15_000,
  sendReserveMs: 35_000,
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms))
};

/** What a method of an unknown transaction answers, or undefined when it has none or it throws. */
const askedOf = (tx: unknown, method: string): unknown => {
  const read = Predicate.hasProperty(tx, method) ? tx[method] : undefined;
  if (typeof read !== 'function') return undefined;
  try {
    const answer: unknown = Reflect.apply(read, tx, []);
    return answer;
  } catch {
    /* An unreadable answer is not known, never guessed. */
    return undefined;
  }
};

const hashOf = (tx: unknown): string | null => {
  const h = askedOf(tx, 'transactionHash');
  return h === undefined || h === null ? null : String(h);
};

const identifiersOf = (tx: unknown): string[] => {
  const ids = askedOf(tx, 'identifiers');
  return Array.isArray(ids) ? ids.filter((id: unknown): id is string => typeof id === 'string') : [];
};

const isObject = (x: unknown): x is object => x !== null && (typeof x === 'object' || typeof x === 'function');

/** What a fee payer may ask of the funded wallet it pays with, and nothing more. */
export interface SponsorWallet {
  /** The wallet's sealed handle for a finalised transaction (`finalisedHandleFor`); refuses anything else. */
  handleOf(tx: unknown): FinalizedTx;
  /** The ledger's own transaction a handle carries, which the fee ceiling and the hash are read from; null if none. */
  ledgerTransactionOf(tx: FinalizedTx): unknown;
  /** Adds the DUST leg to a transaction its owner already balanced and signed, leaving the other legs as they are. */
  balanceFinalizedTransaction: WalletFacade['balanceFinalizedTransaction'];
  finalizeRecipe: WalletFacade['finalizeRecipe'];
  /** Submits; on failure the wallet SDK releases the booking only for a first send it finds in no block. */
  submitTransaction: WalletFacade['submitTransaction'];
  /** Releases coins a balance booked and nothing spent: a recipe or the transaction it became. */
  revert: WalletFacade['revert'];
  /** The fee expected with the balancing leg included, read before anything is booked. */
  estimateFee(tx: FinalizedTx, ttl: Date): Promise<bigint>;
  /** The fee the chain charged, or null when it cannot be said; never a difference of balances. */
  paidFee(ref: string): Promise<bigint | null>;
  /** The wallet SDK's lifecycle records: each transaction it holds coins for, and whether it still awaits an answer. */
  lifecycle(): Promise<readonly LifecycleEntry[]>;
  /** The wallet's own view of the network's DUST; a wallet without one pays without waiting. */
  view?: FeePayerView;
  balances(): Promise<{ dust: bigint; night: bigint }>;
}

/** The token kinds each party balances: constants, so no caller can widen either into a double spend. */
export const CUSTOMER_BALANCES = CUSTOMER_TOKEN_KINDS;
export const SPONSOR_BALANCES = SPONSOR_TOKEN_KINDS;

/**
 * The sealed handle for a finalised transaction: a handle this wallet SDK sealed as it is, and anything that writes
 * itself out as bytes adopted by the wallet.
 *
 * @param adopt The wallet's own adoption of a transaction's bytes.
 * @returns A function that gives the handle for what it is handed.
 * @throws {FeeNotPaid} When it is handed something that is not a transaction.
 */
export const finalisedHandleFor =
  (adopt: WalletFacade['adoptTransaction']) =>
  (tx: unknown): FinalizedTx => {
    if (WalletTransaction.is(tx)) {
      const finalised = WalletTransaction.atStage(tx, 'Finalized');
      if (finalised._tag === 'Some') return finalised.value;
    }
    const serialize = typeof tx === 'object' && tx !== null && 'serialize' in tx ? tx.serialize : undefined;
    if (typeof serialize !== 'function') {
      throw new FeeNotPaid(
        'the fee payer was handed something that is not a finalised transaction, so no fee was paid and nothing was sent.'
      );
    }
    return adopt(serialize.call(tx), 'Finalized');
  };

/** A refusal at the network's door, and whether the wallet SDK still holds the fee booked for it. */
interface Refused {
  readonly refusal: PoolRefusal;
  readonly held: boolean;
}

/**
 * What a person is told after a refusal: `what` says what happened; a fee still held stops every other fee until the
 * step's deadline, so they are told to wait for it rather than that nothing was lost.
 */
const refusedWords = (what: string, held: boolean, minutesLeft: number | null): string => {
  if (!held) return `${what} No fee was paid, so nothing was lost: try the step again.`;
  const when =
    minutesLeft === null ? 'in a few minutes' : `in about ${minutesLeft} minute${minutesLeft === 1 ? '' : 's'}`;
  return (
    `${what} No fee was paid, but the fee set aside for it stays held until the step's deadline passes ${when}, ` +
    'and the fee service cannot pay another fee until then: try the step again after that.'
  );
};

const NOT_TAKEN_IN = 'the network did not take this step in, so it was not sent and cannot land.';

/** Pays the DUST fee of one operation at a time, checked against a ceiling, and submits it. */
export class WalletFeeSponsor implements FeeSponsor {
  /* The company and estimate of the transaction in flight, known nowhere else when the fee is recorded. */
  private company: string | null = null;
  private estimated: bigint | null = null;
  /** What each finalised transaction was made from, so a refused spend proof can be paid again with a fresh one. */
  private readonly madeFrom = new WeakMap<object, { customerFinalised: unknown; ttl: Date }>();
  /** Which company each finalised transaction's fee was paid for, and its estimate, for the record when it lands. */
  private readonly paidFor = new WeakMap<object, { company: string | null; estimated: bigint | null }>();
  /** Every transaction whose fee is already in the sponsored-fee record. */
  private readonly recorded = new WeakSet<object>();
  /** The wallet that booked each recipe and finished transaction: a booking is given back by the wallet that holds it. */
  private readonly bookedBy = new WeakMap<object, SponsorWallet>();
  /** Every transaction already handed to the network: a refusal of a second copy says nothing about the first. */
  private readonly handedIn = new WeakSet<object>();
  /** When the write this fee payer is paying for began: the lane names the company at the start of every write. */
  private writeStartedAt: number | null = null;

  /**
   * Pays with `wallet`, at most `ceiling` per transaction (refusing to be built without one), telling `onPay` and
   * recording in `fees` each fee paid; `held` hands over a rebuilt wallet.
   */
  constructor(
    private wallet: SponsorWallet,
    private ceiling: FeeCeiling,
    private onPay?: (info: { fee?: bigint; remaining?: bigint }) => void,
    private fees?: SponsoredFeeSink,
    private timing: ViewTiming = VIEW_TIMING,
    private held?: SponsorWalletHeld
  ) {
    if (!ceiling || typeof ceiling.perTransaction !== 'bigint' || ceiling.perTransaction <= 0n) {
      throw new Error(
        'a fee payer was about to be built with no ceiling on what one transaction may spend, ' +
          'so it was not built. Without one it pays whatever it is handed.'
      );
    }
    const view = wallet.view;
    if (view) this.landed = (tx, deadline) => this.landedOnTheChain(this.wallet.view ?? view, tx, deadline);
  }

  /**
   * Names the company the next transaction is for, and clears the last estimate so it is never filed against this one.
   *
   * @param accountId The company's account.
   */
  payingFor(accountId: string): void {
    this.company = accountId;
    this.estimated = null;
    this.writeStartedAt = this.timing.now();
  }

  /**
   * Waits until the view covers the indexer's newest block and shows the last payment the network accepted.
   * A history that never shows it refuses one fee, then the payment is forgotten and the next fee waits on the view.
   */
  private async waitForTheView(waitMs: number): Promise<void> {
    const view = this.wallet.view;
    if (!view) return;
    const { now, sleep, pollMs } = this.timing;
    const started = now();
    let tip: bigint;
    try {
      tip = await view.tip();
    } catch (e) {
      throw this.notPaid(view, `the indexer could not say how far the network's DUST has got (${messageOf(e)})`);
    }
    for (;;) {
      const atTheTip = dustViewCovers(view.applied(), tip);
      const last = view.lastAccepted;
      const shown = last === null || (await view.shows(last).catch(() => false));
      if (atTheTip && shown) {
        if (last !== null && view.lastAccepted === last) view.lastAccepted = null;
        return;
      }
      if (now() - started >= waitMs) {
        if (!atTheTip) this.held?.recover(`its view of the network's DUST stayed behind the indexer's block ${tip}`);
        if (atTheTip && last !== null) {
          if (view.lastAccepted === last) view.lastAccepted = null;
          view.note(
            `THE WALLET'S HISTORY NEVER SHOWED ITS LAST PAYMENT ${last}: it is no longer waited for, and the next fee waits on the view alone`
          );
        }
        throw this.notPaid(
          view,
          atTheTip
            ? "its view of the network's DUST does not show its own last payment yet"
            : `its view of the network's DUST is behind the indexer's block ${tip}`
        );
      }
      await sleep(pollMs);
    }
  }

  /**
   * A rebuilt wallet takes over between two payments, once the old wallet awaits no answer for anything it sent, and
   * keeps waiting for the last payment the old view had not shown; a lifecycle that cannot be read keeps the old one.
   */
  private async takeHandOver(): Promise<void> {
    if (!this.held) return;
    const awaiting = await this.wallet.lifecycle().then(
      (entries) => entries.some(isAwaiting),
      () => true
    );
    if (awaiting) return;
    const next = this.held.next();
    if (!next) return;
    if (next.view && this.wallet.view) next.view.lastAccepted = this.wallet.view.lastAccepted;
    this.wallet = next;
  }

  /** The refusal for a fee not paid; why, with the view's numbers, is for the operator alone. */
  private notPaid(view: FeePayerView, why: string): FeeNotPaid {
    const details = `a fee was not paid: ${why} (${view.numbers()})`;
    view.note(details);
    return new FeeNotPaid(
      'the fee service could not pay this fee because its view of the network is not up to date. No fee was paid and nothing was sent, so nothing was lost: try the step again in a minute.',
      details
    );
  }

  /** Adds the DUST fee to a transaction its owner balanced and signed, proves it and hands back what to submit. */
  async addFeeAndFinalise(customerFinalised: unknown, ttl: Date): Promise<unknown> {
    this.writeStartedAt ??= this.timing.now();
    return this.payFee(customerFinalised, ttl, this.timing.waitMs);
  }

  /** Waits for the view for at most `waitMs`, then balances, proves and checks the fee against the ceiling. */
  private async payFee(customerFinalised: unknown, ttl: Date, waitMs: number): Promise<unknown> {
    await this.takeHandOver();
    await this.waitForTheView(waitMs);
    const handle = this.wallet.handleOf(customerFinalised);
    /* Read before anything is booked: an estimate that does not come back stops nothing, the committed amount decides. */
    this.estimated = await this.wallet.estimateFee(handle, ttl).catch(() => null);
    const tooDear = refusalForExpected(this.estimated, this.ceiling);
    if (tooDear) throw new FeeRefused(tooDear);

    const recipe = await this.wallet
      .balanceFinalizedTransaction(
        handle,
        /* Never the option's default, which balances every kind and would pay the owner's legs from this wallet. */
        { ttl, tokenKindsToBalance: [...SPONSOR_BALANCES] }
      )
      .catch((e: unknown) => {
        this.wallet.view?.note(
          `a fee could not be balanced: ${messageOf(e).slice(0, 200)} (${this.wallet.view.numbers()})`
        );
        if (dustWalletStuck(e)) this.held?.recover('its DUST could not date a spend');
        throw e;
      });

    /* From here the coins are booked; a proof that fails is given back by the wallet SDK itself. */
    const finalised = await this.wallet.finalizeRecipe(recipe);

    const overCeiling = refusalForCommitted(dustSpentBy(this.wallet.ledgerTransactionOf(finalised)), this.ceiling);
    if (overCeiling) {
      try {
        await this.release(finalised);
      } catch {
        /* the refusal is the error to raise */
      }
      throw new FeeRefused(overCeiling);
    }
    if (isObject(recipe)) this.bookedBy.set(recipe, this.wallet);
    if (isObject(finalised)) {
      this.bookedBy.set(finalised, this.wallet);
      this.madeFrom.set(finalised, { customerFinalised, ttl });
      this.paidFor.set(finalised, { company: this.company, estimated: this.estimated });
    }
    return finalised;
  }

  /**
   * Pays a refused spend proof's transaction again with a fresh proof, waiting no longer than the write has left.
   * Neither copy reached the pool, so every failure here says nothing was sent.
   */
  private async payAgain(made: { customerFinalised: unknown; ttl: Date }, first: Refused): Promise<unknown> {
    const { now, writeLimitMs, sendReserveMs, waitMs } = this.timing;
    const left = writeLimitMs - (now() - (this.writeStartedAt ?? now())) - sendReserveMs;
    const minutes = this.minutesLeft(made.ttl);
    if (left <= 0) {
      const what =
        "the network did not accept this step's fee, and no time was left to pay it again, so it was not sent.";
      throw new FeeNotPaid(refusedWords(what, first.held, minutes), first.refusal.text);
    }
    try {
      return await this.payFee(made.customerFinalised, made.ttl, Math.min(waitMs, left));
    } catch (e) {
      if (saysNothingWasSent(e)) throw e;
      const what = "the network did not accept this step's fee, and it could not be paid again, so it was not sent.";
      throw new FeeNotPaid(refusedWords(what, first.held, minutes), e);
    }
  }

  /** Whole minutes, at least one, until a deadline; null when none is known. */
  private minutesLeft(ttl: Date | undefined): number | null {
    return ttl === undefined ? null : Math.max(1, Math.ceil((ttl.getTime() - this.timing.now()) / 60_000));
  }

  /**
   * Hands one transaction to the network once: its reference, the network's refusal, or the error as it came when a
   * block may hold it. A second hand-in of the same transaction is refused, since its refusal could mean it landed.
   */
  private async handIn(tx: unknown): Promise<{ ref: string } | Refused> {
    if (isObject(tx)) {
      if (this.handedIn.has(tx)) throw new AlreadyHandedIn();
      this.handedIn.add(tx);
    }
    const handle = this.wallet.handleOf(tx);
    try {
      return { ref: String(await this.wallet.submitTransaction(handle)) };
    } catch (e) {
      const refusal = poolRefusalOf(e);
      if (refusal === null) throw e;
      const view = this.wallet.view;
      view?.note(`the network refused a payment at admission: ${refusal.text} (${view.numbers()})`);
      return { refusal, held: await this.stillHeld(handle) };
    }
  }

  /**
   * Whether the wallet SDK still holds a refused transaction's booking: it keeps one that shares an earlier send's
   * identifiers until its deadline. A record that cannot be read or matched counts as held.
   */
  private async stillHeld(handle: FinalizedTx): Promise<boolean> {
    const ids = identifiersOf(this.wallet.ledgerTransactionOf(handle));
    if (ids.length === 0) return true;
    const own = (entry: LifecycleEntry) => ids.every((id) => entry.identifiers.includes(id));
    return this.wallet.lifecycle().then(
      (entries) => entries.some((entry) => isAwaiting(entry) && own(entry)),
      () => {
        /* Records that cannot be read never say the fee was let go. */
        return true;
      }
    );
  }

  /**
   * Submits, paying a refused spend proof once more; `NetworkRefused` and `FeeNotPaid` mean nothing was sent, and any
   * other error is raised unchanged because a block may hold the transaction, whose coins then stay booked.
   */
  async submit(finalisedTransaction: unknown): Promise<TxRef> {
    let landed = finalisedTransaction;
    let ref: string;
    const first = await this.handIn(finalisedTransaction);
    if ('ref' in first) {
      ref = first.ref;
    } else {
      const made = isObject(finalisedTransaction) ? this.madeFrom.get(finalisedTransaction) : undefined;
      if (first.refusal.custom !== DUST_SPEND_PROOF_REFUSED || made === undefined) {
        throw new NetworkRefused(
          refusedWords(NOT_TAKEN_IN, first.held, this.minutesLeft(made?.ttl)),
          first.refusal.text
        );
      }
      const again = await this.payAgain(made, first);
      const second = await this.handIn(again);
      if (!('ref' in second)) {
        throw new NetworkRefused(
          refusedWords(NOT_TAKEN_IN, second.held, this.minutesLeft(made.ttl)),
          second.refusal.text
        );
      }
      ref = second.ref;
      landed = again;
    }
    const transactionHash = this.hashOfTransaction(landed);
    if (this.wallet.view) this.wallet.view.lastAccepted = transactionHash;
    /* The money has moved: nothing from here may throw, or the same run is raised again and paid twice. */
    const at = new Date().toISOString();
    const actual = await this.wallet.paidFee(ref).catch(() => null);
    if (isObject(landed)) this.recorded.add(landed);
    if (this.fees) {
      try {
        this.fees.record({ at, company: this.company, estimated: this.estimated, actual, ref });
      } catch {
        /* a record must never turn a payment that landed into a failure */
      }
    }
    if (this.onPay) {
      const balances = await this.wallet.balances().catch(() => null);
      this.onPay({ fee: actual ?? undefined, remaining: balances?.dust });
    }
    return landed === finalisedTransaction || transactionHash === null ? { ref, at } : { ref, at, transactionHash };
  }

  /**
   * Releases coins this fee payer booked and did not spend, through the wallet that booked them; a failure to
   * release is raised, so a caller that counts releases counts coins let go.
   */
  async release(booking: Booking): Promise<void> {
    const owner = isObject(booking) ? (this.bookedBy.get(booking) ?? this.wallet) : this.wallet;
    await owner.revert(booking);
  }

  /**
   * Whether the chain shows a transaction this fee payer finalised: true when the wallet's history shows it; false
   * only once the view is at the tip and the chain's time is past `deadline`; null otherwise. Only with a view.
   */
  readonly landed?: (finalisedTransaction: unknown, deadline: Date) => Promise<boolean | null>;

  /** The hash of a transaction this fee payer handles, or null when it cannot be read: never a guess. */
  private hashOfTransaction(tx: unknown): string | null {
    try {
      return hashOf(this.wallet.ledgerTransactionOf(this.wallet.handleOf(tx)));
    } catch {
      return null; // unreadable: the callers treat null as "not known", never as a hash
    }
  }

  private async landedOnTheChain(
    view: FeePayerView,
    finalisedTransaction: unknown,
    deadline: Date
  ): Promise<boolean | null> {
    const hash = this.hashOfTransaction(finalisedTransaction);
    if (hash === null) return null;
    try {
      if (await view.shows(hash)) {
        view.lastAccepted = hash;
        await this.recordLanded(finalisedTransaction, hash);
        return true;
      }
      const tip = await view.tip();
      if (!dustViewCovers(view.applied(), tip)) return null;
      if (view.chainTime === undefined || (await view.chainTime()) <= deadline.getTime()) return null;
      if (await view.shows(hash)) {
        await this.recordLanded(finalisedTransaction, hash);
        return true;
      }
      return false;
    } catch {
      /* A read that fails says nothing about the chain. */
      return null;
    }
  }

  /* A fee added and handed back is in the record once its transaction lands, as a fee submitted here is. */
  private async recordLanded(finalised: unknown, hash: string): Promise<void> {
    if (!isObject(finalised) || this.recorded.has(finalised) || !this.fees) return;
    this.recorded.add(finalised);
    const paid = this.paidFor.get(finalised);
    const actual = await this.wallet.paidFee(hash).catch(() => null);
    try {
      this.fees.record({
        at: new Date().toISOString(),
        company: paid?.company ?? this.company,
        estimated: paid?.estimated ?? null,
        actual,
        ref: hash
      });
    } catch {
      /* a record must never turn a payment that landed into a failure */
    }
  }

  /**
   * Remaining capacity, both numbers: DUST regenerates from held NIGHT, so running out is a rate, not a balance.
   *
   * @returns The wallet's DUST and NIGHT.
   */
  async capacity(): Promise<{ dust: bigint; night: bigint }> {
    return this.wallet.balances();
  }
}
