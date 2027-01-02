/** The send engine's steps, in order. */
import { nativeToken, shieldedToken } from '@midnightntwrk/ledger-v9';
import type { WalletFacade } from '@midnightntwrk/wallet-sdk';
import type { BalancingRecipe, CombinedTokenTransfer } from '@midnightntwrk/wallet-sdk/facade';
import { MidnightBech32m, ShieldedAddress, UnshieldedAddress } from '@midnightntwrk/wallet-sdk-address-format';
import { Predicate } from 'effect';
import { firstValueFrom } from 'rxjs';
import { dustCoinsSpentBy } from 'vaults-core/midnight/fee-ceiling.js';
import { poolRefusalOf } from 'vaults-core/midnight/node-refusal.js';
import { withinItsTime } from 'vaults-core/midnight/payer-time.js';
import { causesOf, submissionRejectionOf } from 'vaults-core/midnight/wallet-sdk-failure.js';

import { describeFailure } from '../lib/failure-text.js';
import { carriedBy } from './carried.js';
import type { CoinsInHand } from './coins-in-hand.js';
import {
  answerFor,
  type ChainReader,
  LOOK_EVERY_MS,
  SHOWN_ONCE_FINAL_MS,
  watchedOnTheChain
} from './seen-on-the-chain.js';
import type { SendDoors, SendFacts, SendPlan, SendStage, SendState } from './send.js';
import { notKnownWords, recipientBech32 } from './send.js';
import {
  feeFromRecipe,
  identifiersOf,
  partsPaying,
  unshieldedStarsTo,
  unsignedUnshieldedInputs
} from './send-recipe.js';
import {
  type AtThePress,
  isFinal,
  type PendingOutcome,
  type SendAsked,
  type SendRefusal,
  SendRefused
} from './send-record.js';
import { endShownBy, heldByTheChain, whatBecameOf } from './what-became-of-a-send.js';

/*
 * The send engine's steps in order: balance and ask, sign and prove, write down, submit and watch the chain.
 * Each returns what the next needs, or null once it has told the screen why the payment stopped.
 */

/** How long a silent submission is given before the screen says the outcome is not known yet. */
export const SUBMIT_QUIET_MS = 45_000;

const HOUR_MS = 60 * 60 * 1000;
/** A final payment is shown within moments, and the person is waiting. */
const ONCE_FINAL_LOOK_EVERY_MS = 1_000;

/** One send's own state: what it tells the screen, its clock, the person's choice and the watch on the chain. */
export interface SendRun {
  /** When the person pressed Send, epoch ms. */
  readonly pressedAt: number;
  readonly tell: (state: SendState) => void;
  readonly enterStage: (stage: SendStage) => void;
  readonly leaveStages: () => void;
  readonly stopWatching: () => void;
  readonly choice: () => Promise<'confirm' | 'cancel'>;
  /** What `waited` answers, or null as soon as the person cancels. */
  readonly unlessCancelled: <T>(waited: Promise<T>) => Promise<T | null>;
  readonly decideAs: (choice: 'confirm' | 'cancel') => void;
  readonly detach: () => void;
  readonly detached: () => boolean;
  readonly watching: () => boolean;
  /** Keeps what ends the watch on the chain, run when the outcome is known or the screen is left. */
  readonly watchUntil: (stop: () => void) => void;
  /** Resolves once the chain is watched no more. */
  readonly watched: () => Promise<void>;
}

/** The state one send keeps while it runs. */
export function sendRun(onState: (state: SendState) => void): SendRun {
  let detached = false;
  let decided: 'confirm' | 'cancel' | null = null;
  let decide: ((choice: 'confirm' | 'cancel') => void) | null = null;
  const cancelling = new AbortController();

  /* The watch on the chain, from the moment the outcome is not known until an answer or the screen leaving;
   * the stored record keeps the question for the home screen either way. */
  let watcher: (() => void) | null = null;
  let over: () => void = () => undefined;
  let watched = Promise.resolve();
  const stopWatching = (): void => {
    watcher?.();
    watcher = null;
    over();
  };

  /* Each working stage re-announces itself every second from this clock, because the wallet SDK does not always
   * report its own silence. */
  let ticker: ReturnType<typeof setInterval> | null = null;
  const tell = (state: SendState): void => {
    if (!detached) onState(state);
  };
  const enterStage = (stage: SendStage): void => {
    if (ticker) clearInterval(ticker);
    const startedAt = Date.now();
    tell({ name: 'working', stage, forMs: 0 });
    ticker = setInterval(() => {
      tell({ name: 'working', stage, forMs: Date.now() - startedAt });
    }, 1_000);
  };
  const leaveStages = (): void => {
    if (ticker) {
      clearInterval(ticker);
      ticker = null;
    }
  };

  return {
    pressedAt: Date.now(),
    tell,
    enterStage,
    leaveStages,
    stopWatching,
    choice: () =>
      decided !== null
        ? Promise.resolve(decided)
        : new Promise<'confirm' | 'cancel'>((resolve) => {
            decide = resolve;
          }),
    unlessCancelled: (waited) =>
      new Promise((resolve, reject) => {
        waited.then(resolve, reject);
        if (cancelling.signal.aborted) resolve(null);
        cancelling.signal.addEventListener('abort', () => resolve(null));
      }),
    decideAs: (choice) => {
      /* The first choice stands: a payment on its way is not cancelled by a screen that is left. */
      if (decided !== null) return;
      decided = choice;
      if (choice === 'cancel') cancelling.abort();
      decide?.(choice);
    },
    detach: () => {
      detached = true;
      leaveStages();
      stopWatching();
    },
    detached: () => detached,
    watching: () => watcher !== null,
    watchUntil: (stop) => {
      watcher = stop;
      watched = new Promise((resolve) => {
        over = resolve;
      });
    },
    watched: () => watched
  };
}

/** What the first step hands on: a balanced recipe the person said yes to. */
export interface Confirmed {
  readonly facade: WalletFacade;
  readonly recipe: BalancingRecipe;
  /** The payment's coins, held from their choice until its hand-over is answered or they are given back. */
  readonly inHand: Pick<CoinsInHand<unknown>, 'leaves' | 'giveBack' | 'over'>;
  readonly facts: SendFacts;
  readonly ttl: Date;
  /** The records of this same payment that were here at the press. */
  readonly before: AtThePress;
}

type Booked = Parameters<WalletFacade['revert']>[0];
type Held = Pick<Confirmed, 'facade' | 'inHand'>;

/** Gives back the coins a payment set aside. It is best effort: what stopped the payment is told either way. */
const released = async ({ facade, inHand }: Held, booked: Booked): Promise<void> => {
  await inHand
    .giveBack(() => facade.revert(booked))
    .catch((cause: unknown) => {
      console.warn('The coins of a payment that was not sent are given back only when its hour is over.', cause);
    });
};

/** Reads the transaction the coins were booked for; a read that throws releases the booking, as nothing was sent. */
const readOrRelease = async <T>(held: Held, booked: Booked, read: () => T | Promise<T>): Promise<T> => {
  try {
    return await read();
  } catch (e) {
    await released(held, booked);
    throw e;
  }
};

/** The one output the plan pays, in the facade's own transfer shape. */
const outputOf = (plan: SendPlan): CombinedTokenTransfer => {
  return plan.recipient.kind === 'unshielded'
    ? {
        type: 'unshielded' as const,
        outputs: [
          {
            type: nativeToken().raw,
            receiverAddress: MidnightBech32m.parse(plan.recipient.bech32).decode(
              UnshieldedAddress,
              String(MidnightBech32m.parse(plan.recipient.bech32).network)
            ),
            amount: plan.stars
          }
        ]
      }
    : {
        type: 'shielded' as const,
        outputs: [
          {
            type: shieldedToken().raw,
            receiverAddress: MidnightBech32m.parse(plan.recipient.address.bech32).decode(
              ShieldedAddress,
              plan.recipient.address.network
            ),
            amount: plan.stars
          }
        ]
      };
};

/** Tells why a payment stopped before it left, with the technical text beside the words. */
function toldRefused({ tell, leaveStages }: SendRun, refused: SendRefused): null {
  const details = refused.cause === undefined ? {} : { details: describeFailure(refused.cause) };
  leaveStages();
  tell({ name: 'refused', code: refused.code, message: refused.message, ...details });
  return null;
}

/** Tells that the person stopped the payment before it was confirmed. */
function toldCancelled({ tell, leaveStages }: SendRun): null {
  leaveStages();
  tell({ name: 'cancelled' });
  return null;
}

/** What was thrown, as a refusal: one of ours as it is, and any other as the one named here. */
const asRefusal = (cause: unknown, code: SendRefusal): SendRefused =>
  cause instanceof SendRefused ? cause : new SendRefused(code, { cause });

/**
 * Asks the chain about each earlier payment of this same money that only the node refused, since a dishonest node can pass
 * on what it says it refused: at the press, and again just before this one leaves, for the confirm screen may stand for an hour.
 */
async function noneLandedAfterAll({ chain, pending }: SendDoors, before: AtThePress): Promise<void> {
  for (const [key, send] of before) {
    if (send === null) continue;
    const held = await heldByTheChain(send, chain);
    if (held === null) throw new SendRefused('not-asked');
    if (held === 'none') continue;
    const outcome: PendingOutcome = held === 'untold' ? { name: 'unconfirmed', at: Date.now() } : held;
    await pending.settle(key, outcome);
    if (outcome.name !== 'failed')
      throw new SendRefused(outcome.name === 'sent' ? 'landed-after-all' : 'not-confirmed');
  }
}

/** Balances the payment, reads back what it will do and asks the person; null when it was refused or cancelled. */
export async function balancedAndConfirmed(run: SendRun, doors: SendDoors, plan: SendPlan): Promise<Confirmed | null> {
  const { tell, enterStage, leaveStages } = run;
  enterStage('starting');
  /* A person who believes a payment failed sends it again, so the records are asked before any wallet is reached. */
  const payment = { recipientBech32: recipientBech32(plan.recipient), stars: plan.stars };
  let before: AtThePress;
  try {
    before = await doors.pending.atThePress(payment);
    await noneLandedAfterAll(doors, before);
  } catch (e) {
    return toldRefused(run, asRefusal(e, 'not-read'));
  }

  const opened = await run.unlessCancelled(
    doors.facade().then(async (facade) => ({ facade, holds: await facade.waitForSyncedState() }))
  );
  if (opened === null) return toldCancelled(run);
  const { facade, holds } = opened;
  const now = facade.clock.now();
  const nightBefore =
    plan.recipient.kind === 'unshielded'
      ? (holds.unshielded.balances[nativeToken().raw] ?? 0n)
      : (holds.shielded.balances[shieldedToken().raw] ?? 0n);
  const dustBefore = holds.dust.balance(now);

  /* The confirmation is read from the recipe the facade builds and balances. */
  enterStage('balancing');
  const output = outputOf(plan);
  /* A transaction not on chain past its TTL can never land, so the watch on it comes to an end. */
  const ttl = new Date(facade.clock.now().getTime() + (doors.ttlMs ?? HOUR_MS));
  const inHand = await doors.inHand(
    () => facade.transferTransaction([output], { ttl }),
    (chosen) => facade.revert(chosen)
  );
  const recipe = inHand.chosen;
  const held = { facade, inHand };

  /* READ BACK what will actually happen. */
  const feeSpecks = await readOrRelease(held, recipe, () => feeFromRecipe(recipe));
  let stars = plan.stars;
  let readBack: SendFacts['readBack'] = 'builder-input';
  if (plan.recipient.kind === 'unshielded') {
    const to = plan.recipient.hex;
    stars = await readOrRelease(held, recipe, () => unshieldedStarsTo(recipe, to));
    readBack = 'transaction';
    /* A transaction that does not pay what the plan said is a defect in this wallet, and no person is asked to
     * approve it. */
    if (stars !== plan.stars) {
      await released(held, recipe);
      const cause = `the form said ${plan.stars} STARs and the transaction says ${stars}`;
      return toldRefused(run, new SendRefused('went-wrong', { cause: new Error(cause) }));
    }
  }
  const facts: SendFacts = {
    kind: plan.recipient.kind,
    recipientBech32: recipientBech32(plan.recipient),
    stars,
    readBack,
    feeSpecks,
    nightBefore,
    nightAfter: nightBefore - stars,
    dustBefore,
    dustAfter: dustBefore - feeSpecks
  };

  /*
   * A record is kept for one day past its payment's deadline. A press this old could outlive the record of an identical
   * payment made since, so it is refused.
   */
  if (Date.now() - run.pressedAt > HOUR_MS) {
    await released(held, recipe);
    return toldRefused(run, new SendRefused('started-long-ago'));
  }

  /* Nothing is signed, proved or sent yet, so cancelling releases the coins the balancer booked. */
  leaveStages();
  tell({ name: 'confirm', facts });
  const choice = await run.choice();
  if (choice === 'cancel') {
    await released(held, recipe);
    return toldCancelled(run);
  }
  return { facade, inHand, recipe, facts, ttl, before };
}

/** What the second step hands on: the signed recipe and its proved transaction. */
export interface Proven {
  readonly signed: BalancingRecipe;
  readonly finalized: Awaited<ReturnType<WalletFacade['finalizeRecipe']>>;
}

/** Signs, counts the signatures, proves and checks the payment; null when it stopped, with the coins released. */
export async function authorisedAndProven(
  run: SendRun,
  doors: SendDoors,
  confirmed: Confirmed
): Promise<Proven | null> {
  const { facade, recipe, inHand } = confirmed;
  const { enterStage } = run;
  /* Signed after the person says yes, since a signature is the authorisation, and before proving, since
   * `finalizeRecipe` binds the intent and a bound intent takes no signature. */
  enterStage('signing');
  let signed: BalancingRecipe;
  try {
    signed = await facade.signRecipe(recipe, doors.signSegment());
  } catch (cause) {
    await released(confirmed, recipe);
    return toldRefused(run, new SendRefused('went-wrong', { cause }));
  }

  /* Counted, not trusted: the simulator accepts an unshielded transfer with no signatures, which the chain refuses,
   * so the wallet checks before spending minutes on a proof. */
  const unsigned = unsignedUnshieldedInputs(signed);
  if (unsigned > 0) {
    await released(confirmed, recipe);
    return toldRefused(
      run,
      new SendRefused('went-wrong', { cause: new Error(`${unsigned} of its inputs carry no signature`) })
    );
  }

  /* A proof that fails is released by the facade itself, so nothing is released here. */
  enterStage('proving');
  let finalized;
  try {
    finalized = await facade.finalizeRecipe(signed);
  } catch (cause) {
    inHand.over();
    return toldRefused(run, new SendRefused('went-wrong', { cause }));
  }

  /* Checked before submission, with every check the facade offers, while nothing moved is still true. */
  try {
    await facade.validateTransaction(finalized, {
      flags: { enforceBalancing: true, verifySignatures: true, enforceLimits: true },
      blockData: signed.blockData ?? recipe.blockData
    });
  } catch (cause) {
    await released(confirmed, finalized);
    return toldRefused(run, new SendRefused('went-wrong', { cause }));
  }
  return { signed, finalized };
}

/** Writes the payment down before the network is touched; false, with the coins released, when it was refused. */
async function writtenDownFirst(
  run: SendRun,
  doors: SendDoors,
  confirmed: Confirmed,
  finalized: Proven['finalized'],
  asked: Required<SendAsked>
): Promise<boolean> {
  const { facts, before, inHand } = confirmed;
  const { recipientBech32: to, stars, feeSpecks } = facts;
  try {
    const [key = ''] = asked.identifiers;
    await noneLandedAfterAll(doors, before);
    await doors.pending.write({ ...asked, recipientBech32: to, stars, feeSpecks }, before);
    /* A wallet that is ending sends nothing more, so the record of this payment is taken back. */
    if (inHand.leaves()) return true;
    await doors.pending.takeBack(key);
    throw new Error('the wallet was closed before the payment left');
  } catch (e) {
    await released(confirmed, finalized);
    toldRefused(run, asRefusal(e, 'not-saved'));
    return false;
  }
}

/** Notes how a payment ended. It has left, so a record that cannot be changed now is left to the next look at the chain. */
function settledOnRecord({ pending }: SendDoors, key: string, outcome: PendingOutcome): void {
  pending.settle(key, outcome).catch((cause: unknown) => {
    console.warn('The outcome of a payment could not be written down. The home screen looks again.', cause);
  });
}

/**
 * When the node calls a payment final, a block holds it, but its own part may still have failed. The chain shows that a
 * moment later. Null when it does not show it in time.
 */
async function shownOnceFinal(chain: ChainReader, send: SendAsked): Promise<PendingOutcome | null> {
  const look = async () => endShownBy(await answerFor(send.identifiers, chain.status), send);
  const watch = watchedOnTheChain(look, ONCE_FINAL_LOOK_EVERY_MS);
  const first = look().then((seen) => seen ?? watch.answered);
  const shown = await withinItsTime(first, SHOWN_ONCE_FINAL_MS, () => null);
  watch.stop();
  return shown;
}

/** Writes the payment down, submits it and watches the chain until it has an answer. */
export async function submittedAndWatched(
  run: SendRun,
  doors: SendDoors,
  confirmed: Confirmed,
  { finalized }: Proven
): Promise<void> {
  const { tell, enterStage, leaveStages, stopWatching } = run;
  const { facade, facts, ttl, inHand } = confirmed;
  /* From here a transaction can land without this wallet hearing: only a refusal at the node's door is told as failed,
   * any other failure as not known yet. */
  enterStage('submitting');
  const quietMs = doors.submitQuietMs ?? SUBMIT_QUIET_MS;
  const { feeSpent, ...asked } = await readOrRelease(confirmed, finalized, async () => {
    const { progress } = await firstValueFrom(facade.dust.state);
    return {
      identifiers: identifiersOf(finalized),
      kind: facts.kind,
      parts: partsPaying(finalized),
      ttlAt: ttl.getTime(),
      feeSpent: dustCoinsSpentBy(carriedBy(finalized)),
      fromBlock: String(progress.highestIndex)
    };
  });
  const { identifiers } = asked;
  const send = { ...asked, feeSpent: feeSpent.map(String) };
  const pendingKey = identifiers[0] ?? '';
  if (!(await writtenDownFirst(run, doors, confirmed, finalized, send))) return;
  if ((await doors.saveNow?.()) === false)
    doors.pending.leftUnsaved(pendingKey).catch((cause: unknown) => {
      console.warn('That a payment left unsaved could not be written down.', cause);
    });

  /* Once the outcome is not known, the payment is looked for until it is; leaving the screen stops only this watcher, and the
   * home screen carries on. */
  let ended: PendingOutcome | null = null;
  const settleAs = (outcome: PendingOutcome, details?: string): void => {
    ended = outcome;
    stopWatching();
    leaveStages();
    settledOnRecord(doors, pendingKey, outcome);
    tell(toldAs(outcome, identifiers, facts, details));
  };
  const startWatching = (): void => {
    if (run.watching() || run.detached()) return;
    const lookAt = whatBecameOf(send, doors.chain);
    const wallet = { facade, dustReadings: doors.dustReadings ?? (() => []) };
    const watch = watchedOnTheChain(() => lookAt(wallet), doors.watchEveryMs ?? LOOK_EVERY_MS);
    run.watchUntil(watch.stop);
    void watch.answered.then((outcome) => {
      settleAs(outcome);
    });
  };

  const notKnownYet = (told: { readonly message: string; readonly details?: string }): void => {
    /* The stage's clock is stopped first, or its next tick would take these words off the screen. */
    leaveStages();
    tell({ name: 'unknown', identifiers, facts, stillWaiting: true, ...told });
    startWatching();
  };
  /* What the network showed stands: a later answer of the submission never replaces it. */
  const isShown = (): boolean => ended !== null && isFinal(ended);

  const submitted = facade.submitTransaction(finalized).finally(inHand.over);
  const quiet = setTimeout(() => {
    notKnownYet({
      message:
        'The network has not answered yet. The payment may still go through. Do not send it again. The wallet ' +
        'checks while it is open and shows the result on the home screen.'
    });
  }, quietMs);
  try {
    await submitted;
    clearTimeout(quiet);
    if (isShown()) return;
    const shown = await shownOnceFinal(doors.chain, send);
    if (!isShown()) settleAs(shown ?? { name: 'sent', at: Date.now(), unseen: true });
  } catch (e) {
    clearTimeout(quiet);
    if (isShown()) return;
    const refusal = poolRefusalOf(e);
    if (refusal !== null) doors.refused?.(refusal, feeSpent);
    const rejection = submissionRejectionOf(e);
    const back = refusal !== null && e === rejection && (await releasedByTheWallet(facade, identifiers));
    /* One told meanwhile as not known stays so on its record, whatever the node says this late. */
    if (refusal?.when === 'at-the-door' && ended === null) {
      const reason = notIncludedWords(rejection, back);
      settleAs({ name: 'failed', at: Date.now(), reason, atTheDoor: true }, describeFailure(e));
      return;
    }
    if (ended === null)
      notKnownYet({
        message: notKnownWords({ letGo: refusal !== null, back }),
        details: describeFailure(e)
      });
  }
}

/** How a payment ended, as its own screen tells it. */
function toldAs(
  outcome: PendingOutcome,
  identifiers: readonly string[],
  facts: SendFacts,
  details: string | undefined
): SendState {
  switch (outcome.name) {
    case 'sent':
      return {
        name: 'sent',
        txId: identifiers[0] ?? '',
        facts,
        ...(outcome.unseen === true && { unseen: true })
      };
    case 'failed':
      return {
        name: 'failed',
        identifiers,
        facts,
        message: outcome.reason,
        ...(outcome.atTheDoor === true && { atTheDoor: true }),
        ...(details !== undefined && { details })
      };
    case 'never':
      return { name: 'never', identifiers, facts };
    case 'unconfirmed':
    case 'let-go':
      return {
        name: 'unconfirmed',
        identifiers,
        facts,
        ...(outcome.name === 'unconfirmed' && outcome.feeGone === true && { feeGone: true })
      };
  }
}

/** Whether the wallet SDK gave back what a send booked: its lifecycle record for these identifiers reads reverted. */
async function releasedByTheWallet(facade: WalletFacade, identifiers: readonly string[]): Promise<boolean> {
  if (identifiers.length === 0) return false;
  try {
    const { lifecycle } = await firstValueFrom(facade.state());
    return lifecycle.some(
      (entry) => entry.status._tag === 'Reverted' && identifiers.every((id) => entry.identifiers.includes(id))
    );
  } catch {
    /* A record that cannot be read never says the money is back. */
    return false;
  }
}

/** What the person is told when no block holds the payment: refused or never sent, and whether the money is back. */
function notIncludedWords(rejection: unknown, back: boolean): string {
  const neverReached = causesOf(rejection).some((cause) => Predicate.isTagged(cause, 'ConnectionError'));
  const what = neverReached
    ? 'This wallet could not reach the network to send this payment.'
    : 'The network did not accept this payment.';
  return back
    ? `${what} The money is back in this wallet for now.`
    : `${what} The money for it stays held in this wallet until the network's final answer is known, so your ` +
        'balance may leave it out for now.';
}
