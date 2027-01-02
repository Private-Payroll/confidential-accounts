/** The fee payer: it adds the DUST fee to transactions other people built, balanced and signed, and hands them back. */
import { type FinalizedTx, WalletTransaction } from '@midnightntwrk/wallet-sdk';
import { isAwaiting, type LifecycleEntry, type WalletFacade } from '@midnightntwrk/wallet-sdk/facade';
import { Predicate } from 'effect';

import { NothingWasSent } from '../core/nothing-was-sent.js';
import { messageOf } from '../core/what-was-thrown.js';
import {
  dustCoinsSpentBy,
  dustSpentBy,
  type FeeCeiling,
  FeeRefused,
  refusalForCommitted,
  refusalForExpected
} from './fee-ceiling.js';
import { dustViewCovers, dustWalletStuck, type FeePayerView, VIEW_TIMING, type ViewTiming } from './fee-payer-view.js';
import { mayLandUntil } from './intent-lifetime.js';
import type { FeePayer } from './ledger.js';
import { ASK_THE_CHAIN_AGAIN_MS, OUR_PAYER_ANSWERS_WITHIN_MS } from './payer-time.js';
import type { SponsoredFeeSink } from './sponsored-fees.js';
import { type Booking, SPONSOR_TOKEN_KINDS } from './token-kinds.js';

/** No fee was paid and nothing was sent: the fee payer could not pay this one now. The step can be tried again. */
export class FeeNotPaid extends NothingWasSent {
  /** Carried beside the words, so a page can say why in its own. */
  readonly code = 'fee-not-paid';
  /** `cause` is what the operator reads; `until` when the payer expects to pay again, epoch ms, or null when it knows no time. */
  constructor(
    message: string,
    cause?: unknown,
    readonly until: number | null = null
  ) {
    super(message);
    this.name = 'FeeNotPaid';
    if (cause !== undefined) this.cause = cause;
  }
}

/** No fee came back in time or in a form that can be read, though the payer may have set its DUST aside until `until`. */
export class FeeMayBeSetAside extends FeeNotPaid {
  constructor(
    message: string,
    cause: unknown,
    override readonly until: number
  ) {
    super(message, cause, until);
  }
}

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
  /** What the wallet holds, told beside each fee paid. */
  balances(): Promise<{ dust: bigint; night: bigint }>;
}

/** Where the fee payer's wallet is held, when something can build it again. */
export interface SponsorWalletHeld {
  /** A wallet built again since the last payment, handed over between two payments; null when there is none. */
  next(): SponsorWallet | null;
  /** Starts building the fee payer's wallet again, in the background, because the sponsor found it stuck or failing. */
  recover(why: string): void;
  /** Whether a wallet built again waits to take over: until it does, the one in use gives no new fee. */
  waits(): boolean;
  /** Told, before a fee is handed out, until when its transaction can land, epoch ms, so that a restart knows. */
  feeGiven(until: number): Promise<unknown>;
  /** Until when the last fee given can land, or null when none was. */
  lastFeeEnds(): number | null;
  /** Until when no fee is given, because this wallet does not know which coins an earlier run gave away; null when it does. */
  noFeeBefore(): number | null;
  /** Told of a paid transaction the chain never showed by its deadline, with the coins of this wallet that paid it. */
  neverLanded(transaction: object, coins: readonly bigint[]): void;
  /** Writes the wallet's state down, so a restart knows which DUST a fee it handed out has set aside. */
  save(): Promise<unknown>;
}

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

/** What is kept of a fee paid until the chain says what became of it. */
interface PaidFee {
  readonly company: string | null;
  readonly estimated: bigint | null;
  readonly coins: readonly bigint[];
}

/** Whether this machine's clock alone ended a fee's record, which says nothing of a block the indexer has yet to show. */
const endedByTheClock = ({ status }: LifecycleEntry): boolean =>
  status._tag === 'Rejected' && status.reason._tag === 'TTLPassed';

/** Pays the DUST fee of one operation at a time, checked against a ceiling. */
export class WalletFeeSponsor implements FeePayer {
  readonly oneAtATime = true;
  readonly answersWithinMs = OUR_PAYER_ANSWERS_WITHIN_MS;
  /* The company and estimate of the transaction in flight, known nowhere else when the fee is recorded. */
  private company: string | null = null;
  private estimated: bigint | null = null;
  /** Which company each finalised transaction's fee was paid for, its estimate, and the coins this payer paid it from. */
  private readonly paidFor = new WeakMap<object, PaidFee>();
  /** Every transaction whose fee is already in the sponsored-fee record. */
  private readonly recorded = new WeakSet<object>();
  /** The wallet that booked each recipe and finished transaction: a booking is given back by the wallet that holds it. */
  private readonly bookedBy = new WeakMap<object, SponsorWallet>();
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
  }

  /**
   * Waits until the view covers the indexer's newest block and shows the last payment the network accepted.
   * A history that never shows it refuses one fee, then the payment is forgotten and the next fee waits on the view.
   */
  private async waitForTheView(): Promise<void> {
    const view = this.wallet.view;
    if (!view) return;
    const { now, sleep, pollMs, waitMs } = this.timing;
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
   * Switches to a rebuilt wallet between two payments, once the old one awaits no answer for what it sent; the new one
   * waits on for its last payment not yet seen. Until then the old gives no new fee, as that would be awaited too.
   */
  private async takeHandOver(): Promise<void> {
    if (!this.held) return;
    const now = this.timing.now();
    const last = this.held.lastFeeEnds();
    const lands = last === null ? null : mayLandUntil(last);
    const mayLand = lands !== null && now <= lands;
    const awaiting = await this.wallet.lifecycle().then(
      (entries) => entries.some((entry) => isAwaiting(entry) || (mayLand && endedByTheClock(entry))),
      () => mayLand
    );
    if (awaiting) {
      if (!this.held.waits()) return;
      throw this.noFeeYet(mayLand ? lands : now + ASK_THE_CHAIN_AGAIN_MS);
    }
    const next = this.held.next();
    if (!next) return;
    if (next.view && this.wallet.view) next.view.lastAccepted = this.wallet.view.lastAccepted;
    this.wallet = next;
  }

  /** The refusal while an earlier fee can still land and this wallet cannot tell its coins from free ones. */
  private noFeeYet(until: number): FeeNotPaid {
    const why = `no new fee before ${new Date(until).toLocaleTimeString()}: a fee given earlier can still land until then`;
    this.wallet.view?.note(why);
    return new FeeNotPaid(
      'the fee service gives no new fee for a few minutes, until the last one it gave has landed or run out. No fee was paid and nothing was sent, so nothing was lost: try the step again then.',
      why,
      until
    );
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

  /**
   * Adds the fee to a transaction its owner sends. The wallet's state is written down first: after a restart the
   * wallet would otherwise count this DUST free while the transaction can still land.
   */
  async addFeeToHandBack(customerFinalised: unknown, ttl: Date): Promise<{ finalised: unknown }> {
    const closed = this.held?.noFeeBefore() ?? null;
    if (closed !== null) throw this.noFeeYet(closed);
    const finalised = await this.payFee(customerFinalised, ttl);
    try {
      await this.held?.feeGiven(ttl.getTime());
      await this.held?.save();
    } catch (e) {
      this.wallet.view?.note(`the fee payer's wallet could not be written down after a fee: ${messageOf(e)}`);
    }
    return { finalised };
  }

  /** Waits for the view, then balances, proves and checks the fee against the ceiling. */
  private async payFee(customerFinalised: unknown, ttl: Date): Promise<unknown> {
    await this.takeHandOver();
    await this.waitForTheView();
    const handle = this.wallet.handleOf(customerFinalised);
    /*
     * Read before any coins are booked. A failed estimate stops nothing, because the amount actually committed is
     * checked afterwards.
     */
    this.estimated = await this.wallet.estimateFee(handle, ttl).catch(() => null);
    const tooDear = refusalForExpected(this.estimated, this.ceiling);
    if (tooDear) throw new FeeRefused(tooDear);

    const recipe = await this.wallet
      .balanceFinalizedTransaction(
        handle,
        /* Never the option's default, which balances every kind and would pay the owner's legs from this wallet. */
        { ttl, tokenKindsToBalance: [...SPONSOR_TOKEN_KINDS] }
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
      const theirs = new Set(dustCoinsSpentBy(this.wallet.ledgerTransactionOf(handle)));
      const coins = dustCoinsSpentBy(this.wallet.ledgerTransactionOf(finalised)).filter((coin) => !theirs.has(coin));
      this.paidFor.set(finalised, { company: this.company, estimated: this.estimated, coins });
    }
    return finalised;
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
      this.neverLanded(finalisedTransaction);
      return false;
    } catch {
      /* A read that fails says nothing about the chain. */
      return null;
    }
  }

  private neverLanded(finalised: unknown): void {
    if (!isObject(finalised) || this.bookedBy.get(finalised) !== this.wallet) return;
    this.held?.neverLanded(finalised, this.paidFor.get(finalised)?.coins ?? []);
  }

  /* A fee is in the record, and told, once its transaction lands: until then nobody knows it was paid. */
  private async recordLanded(finalised: unknown, hash: string): Promise<void> {
    if (!isObject(finalised) || this.recorded.has(finalised)) return;
    this.recorded.add(finalised);
    const paid = this.paidFor.get(finalised);
    const actual = await this.wallet.paidFee(hash).catch(() => null);
    try {
      this.fees?.record({
        at: new Date().toISOString(),
        company: paid?.company ?? this.company,
        estimated: paid?.estimated ?? null,
        actual,
        ref: hash
      });
    } catch {
      /* a record that cannot be written changes nothing of what landed */
    }
    if (this.onPay) {
      const balances = await this.wallet.balances().catch(() => null);
      this.onPay({ fee: actual ?? undefined, remaining: balances?.dust });
    }
  }
}
