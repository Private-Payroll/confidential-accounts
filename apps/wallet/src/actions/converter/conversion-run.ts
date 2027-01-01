/** One run of a conversion: found as it is kept or kept anew, made, asked about, sent and waited for. */
import type { ConversionState } from 'midnight-identity/profile/act-intents-converter';
import type { ActIntent } from 'midnight-identity/profile/request';
import { redeemRequest, wrapRequest } from 'native-token-converter';
import { withinItsTime } from 'vaults-core/midnight/payer-time.js';

import { NETWORK } from '../../config.js';
import { nameOf } from '../../lib/failure-text.js';
import { type StepEnd, StepRefused, type Words } from '../definition.js';
import type { StraightDoor } from '../step-views.js';
import type { NamedContext } from '../with-named-doors.js';
import {
  type Asked,
  askedIn,
  type Direction,
  earlierEnded,
  landedIn,
  linesAsked,
  type Moved,
  type WhyStopped,
  whyWords
} from './conversion-words.js';
import { type ConversionEnd, converted, lookedFor } from './converted-here.js';
import {
  AnotherConversionOpen,
  AnotherUnderThisPayment,
  ConversionNotReadHere,
  type ConversionsKept,
  conversionsKept,
  type ConversionToKeep,
  type KeptConversion
} from './kept.js';

type Context = NamedContext<'conversion'>;

/** How long before the action's time is over it stops by itself, in milliseconds, so that its last word is the record's. */
const STOPS_BEFORE_THE_END_MS = 5_000;
/** How much of that its end is waited for before the record is read as it is. */
const ENDS_WITHIN_MS = 3_000;

/** The hash of a transaction as the page takes one. */
const HASH = /^[0-9a-f]{64}$/u;

const movedBy = ({ request }: KeptConversion): Moved => ({ token: request.token, amount: BigInt(request.amount) });

/** A value that one step waits for and another gives. */
function promised<T>() {
  let give!: (value: T) => void;
  const given = new Promise<T>((resolve) => {
    give = resolve;
  });
  return { given, give };
}

/** Why this run ended without a landing, in one word for the page. */
function whyOf(
  became: Exclude<ConversionEnd['became'], 'landed'>,
  { stopped, failure }: ConversionEnd,
  cut: 'stopped' | 'out-of-time' | null
): WhyStopped {
  if (became !== 'not-sent') return became;
  /* A stop answers the question with a no that is not the person's. */
  if (cut !== null) return cut;
  if (stopped?.why === 'declined') return 'declined';
  if (stopped?.why === 'not-enough') return stopped.short?.token === 'dust' ? 'no-dust' : 'not-enough';
  if (stopped?.why === 'refused') return 'would-not-pay';
  /* With nothing that failed, it was found as it had ended before. */
  return stopped === null && failure === undefined ? 'not-sent' : 'not-made';
}

/** The steps of one run, which follow what the wallet's worker says of it. */
export class Conversion {
  readonly #direction: Direction;
  readonly #asked: Asked;
  readonly #fee = promised<bigint>();
  readonly #yes = promised<boolean>();
  readonly #left = promised<null>();
  /** Its end where the time was up first. */
  readonly #over = promised<ConversionEnd>();
  #kept: ConversionsKept | null = null;
  #made: KeptConversion | null = null;
  #earlier: Words | null = null;
  #door: StraightDoor | null = null;
  #end: Promise<ConversionEnd> | null = null;
  #hasLanded = false;
  /** Whether it was sent before this run, and might have landed since. */
  #wasTried = false;
  #isLeft = false;
  #isOutOfTime = false;

  constructor(direction: Direction, intent: ActIntent) {
    this.#direction = direction;
    this.#asked = askedIn(intent);
  }

  #refusal(why: WhyStopped, cause?: unknown): StepRefused {
    if (cause !== undefined) console.warn('A conversion was stopped.', nameOf(cause));
    return new StepRefused(whyWords(why, this.#direction), why, { cause });
  }

  /** Tells the page how it stands. A conversion that did not land stops the action with the wallet's own words for it. */
  #concluded(ctx: Context, end: ConversionEnd, { account }: Pick<KeptConversion, 'account'>): void {
    const { became, txHash } = end;
    ctx.tell({ state: became });
    /* A hash written another way would have the page refuse the whole end, the state with it. */
    if (became === 'landed' && txHash !== null && HASH.test(txHash)) ctx.tell({ landed: txHash });
    if (became === 'landed') {
      this.#hasLanded = true;
      ctx.show(landedIn(this.#direction, ctx.nameOf(account)));
      return;
    }
    /* Only one that may still land counts as out of this wallet's hands. */
    if (became !== 'may-still-land') this.#door?.refusedForGood?.();
    const cut = this.#isOutOfTime ? 'out-of-time' : ctx.signal.aborted ? 'stopped' : null;
    throw this.#refusal(whyOf(became, end, cut), end.failure);
  }

  /** What became of one that was tried before. Nothing is sent, and one that ended is never told as open. */
  async #lookedFor(ctx: Context, kept: ConversionsKept, its: KeptConversion): Promise<ConversionEnd> {
    const seen = await lookedFor(ctx.ask, kept, its, { isForItsTransaction: true }).catch((cause: unknown) => {
      if (its.ended === null) throw this.#refusal('may-still-land', cause);
      return null;
    });
    if (its.ended !== 'landed' && seen !== null) return seen;
    return { became: 'landed', txHash: seen?.txHash ?? null, stopped: null, failure: undefined };
  }

  /** This payment as it is asked for the first time, to and from the account the person picked. */
  #new(ctx: Context): ConversionToKeep {
    const { account } = ctx;
    if (account === null) throw this.#refusal('no-account');
    const { token, amount, payment } = this.#asked;
    const wanted = { networkId: NETWORK, token, amount };
    try {
      const request =
        this.#direction === 'wrap'
          ? wrapRequest({ ...wanted, to: ctx.addressOf('private', account) })
          : redeemRequest({ ...wanted, to: ctx.addressOf('public', account) });
      return { payment, account, request };
    } catch (cause) {
      throw this.#refusal('cannot-be-made', cause);
    }
  }

  /** The conversion that is kept for this payment, or null. @throws StepRefused where the record cannot tell */
  async #found(kept: ConversionsKept): Promise<KeptConversion | null> {
    const kind = this.#direction === 'wrap' ? 'wrap' : 'redeem';
    const here = await kept.at({ networkId: NETWORK, kind, token: this.#asked.token }).catch((cause: unknown) => {
      throw this.#refusal(cause instanceof ConversionNotReadHere ? 'not-read' : 'not-kept', cause);
    });
    if (here?.payment !== this.#asked.payment) return null;
    if (here.request.amount !== String(this.#asked.amount)) throw this.#refusal('another-payment');
    return here;
  }

  /** Keeps it before anything of it is built. Another of this token that is still open is looked for first. */
  async #begun(ctx: Context, kept: ConversionsKept, asked: ConversionToKeep): Promise<KeptConversion> {
    try {
      return await kept.begin(asked);
    } catch (cause) {
      if (cause instanceof AnotherUnderThisPayment) throw this.#refusal('another-payment', cause);
      if (cause instanceof ConversionNotReadHere) throw this.#refusal('not-read', cause);
      if (!(cause instanceof AnotherConversionOpen)) throw this.#refusal('not-kept', cause);
      const other = await lookedFor(ctx.ask, kept, cause.kept).catch((why: unknown) => {
        console.warn('An earlier conversion could not be looked for.', nameOf(why));
        return null;
      });
      if (this.#earlier !== null || other === null || other.became === 'may-still-land') {
        ctx.tell({ state: 'no-record' });
        throw this.#refusal('another-open');
      }
      this.#earlier = earlierEnded(movedBy(cause.kept), other.became);
      return this.#begun(ctx, kept, asked);
    }
  }

  /** What is told of it from here on, where nothing of this run has left. */
  readonly #standing = ({ txIds }: KeptConversion): ConversionState =>
    txIds.length > 0 ? 'may-still-land' : 'not-sent';

  /** Only looks for this payment, and never makes or sends one. */
  readonly look = async (ctx: Context): Promise<void> => {
    const kept = conversionsKept(ctx.records);
    const here = await this.#found(kept);
    if (here === null) {
      ctx.tell({ state: 'no-record' });
      throw this.#refusal('no-record');
    }
    ctx.tell({ state: here.ended ?? this.#standing(here) });
    this.#concluded(ctx, await this.#lookedFor(ctx, kept, here), here);
  };

  /** Finds this payment as it is kept, or keeps it. One that ended before is answered with how it ended. */
  readonly begin = async (ctx: Context): Promise<void> => {
    const kept = (this.#kept = conversionsKept(ctx.records));
    const here = await this.#found(kept);
    if (here !== null && (here.ended !== null || here.txIds.length > 0)) {
      ctx.tell({ state: here.ended ?? this.#standing(here) });
      const end = await this.#lookedFor(ctx, kept, here);
      if (end.became !== 'may-still-land') {
        this.#concluded(ctx, end, here);
        return;
      }
    }
    /* A payment that was begun goes on from its own account, whichever was picked this time. */
    const made = await this.#begun(ctx, kept, here ?? this.#new(ctx));
    const side = this.#direction === 'wrap' ? 'private' : 'public';
    if (made.request.to !== ctx.addressOf(side, made.account)) throw this.#refusal('not-read');
    ctx.tell({ state: made.ended ?? this.#standing(made) });
    this.#wasTried = made.txIds.length > 0;
    this.#made = made;
  };

  /** Has the worker make it, up to the fee. */
  readonly prove = async (ctx: Context): Promise<StepEnd> => {
    const [made, kept] = [this.#made, this.#kept];
    if (this.#hasLanded || made === null || kept === null) return 'not-needed';
    /* Nobody is left to ask once the person stopped it. */
    ctx.signal.addEventListener('abort', () => this.#yes.give(false), { once: true });
    this.#timed(ctx, kept, made);
    this.#end = converted(ctx.ask, kept, made, {
      stillWanted: () => !ctx.signal.aborted && !this.#isOutOfTime,
      confirm: (fee) => {
        this.#fee.give(fee);
        return this.#yes.given;
      },
      leaves: () => {
        this.#isLeft = true;
        this.#door?.handedOver();
        ctx.tell({ state: 'may-still-land' });
        this.#left.give(null);
      },
      notLeft: () => {
        this.#isLeft = false;
        ctx.tell({ state: this.#standing(made) });
      }
    });
    return this.#until(ctx, this.#fee.given, made);
  };

  /** Ends what has not left just before the action's time is over: another window may have sent this payment meanwhile, which
   * only the record can say. One that has left is told as it left. */
  #timed(ctx: Context, kept: ConversionsKept, made: KeptConversion): void {
    const left = ctx.timeLeft() - STOPS_BEFORE_THE_END_MS;
    if (!Number.isFinite(left)) return;
    const timer = setTimeout(
      () => {
        if (this.#isLeft || ctx.signal.aborted) return;
        this.#isOutOfTime = true;
        this.#yes.give(false);
        const asRecorded = async (): Promise<ConversionEnd> => {
          const here = await kept.at(made.request).catch(() => {
            /* A record that cannot be read rules nothing out. */
            return null;
          });
          const isIts = here?.request.nonce === made.request.nonce;
          const became = isIts
            ? (here.ended ?? (here.txIds.length > 0 ? 'may-still-land' : 'not-sent'))
            : 'may-still-land';
          return { became, txHash: null, stopped: null, failure: undefined };
        };
        const end = this.#end ?? asRecorded();
        void withinItsTime(end, ENDS_WITHIN_MS, () => null).then(async (it) =>
          this.#over.give(it ?? (await asRecorded()))
        );
      },
      Math.max(0, left)
    );
    ctx.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  }

  /** Waits for its next news, or for its end where that comes first. */
  async #until(ctx: Context, news: Promise<unknown>, made: KeptConversion): Promise<StepEnd> {
    const end = await Promise.race([news.then(() => null), this.#end, this.#over.given]);
    if (end !== null) this.#concluded(ctx, end, made);
    return 'done';
  }

  /** Shows the person what is about to be sent and to whom, as it is kept, and sends it on their yes. */
  readonly pay = async (ctx: Context): Promise<StepEnd> => {
    const made = this.#made;
    if (this.#hasLanded || made === null) return 'not-needed';
    const { account, request } = made;
    const fee = await this.#fee.given;
    const lines = linesAsked({
      ...movedBy(made),
      direction: this.#direction,
      origin: ctx.asker.origin,
      account: ctx.nameOf(account),
      address: request.to,
      fee,
      isFromAnother: account !== ctx.account,
      earlier: this.#earlier,
      wasTried: this.#wasTried
    });
    try {
      await ctx.sendStraight(async (door) => {
        this.#door = door;
        const isOver = this.#over.given.then(() => false);
        this.#yes.give(await Promise.race([ctx.confirmFee(lines, fee), isOver]));
        await Promise.race([this.#left.given, this.#end, this.#over.given]);
      });
    } catch (cause) {
      /* A stop. Its end is still waited for, so that the record of this try is closed before the wallet locks. */
      console.warn('A conversion was stopped before it was sent.', nameOf(cause));
    } finally {
      this.#yes.give(false);
    }
    return this.#until(ctx, this.#left.given, made);
  };

  readonly arrive = async (ctx: Context): Promise<StepEnd> => {
    if (this.#hasLanded || this.#end === null || this.#made === null) return 'not-needed';
    this.#concluded(ctx, await this.#end, this.#made);
    return 'done';
  };
}
