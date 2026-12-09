import { nativeToken, shieldedToken } from '@midnightntwrk/ledger-v9';
import type { WalletFacade } from '@midnightntwrk/wallet-sdk';
import { classifySubmissionFailure, SubmissionFailure } from '@midnightntwrk/wallet-sdk/capabilities/submission';
import type { BalancingRecipe, CombinedTokenTransfer } from '@midnightntwrk/wallet-sdk/facade';
import { MidnightBech32m, ShieldedAddress, UnshieldedAddress } from '@midnightntwrk/wallet-sdk-address-format';
import { Predicate } from 'effect';
import { firstValueFrom } from 'rxjs';

import { causesOf, submissionRejectionOf } from '../../../../src/midnight/wallet-sdk-failure.js';
import { describeFailure } from '../lib/failure-text.js';
import type { ChainAnswer, PendingOutcome } from './pending.js';
import { outcomeOfAnswer, TTL_SETTLE_MARGIN_MS } from './pending.js';
import type { SendDoors, SendFacts, SendPlan, SendStage, SendState } from './send.js';
import { recipientBech32 } from './send.js';
import { feeFromRecipe, identifiersOf, unshieldedStarsTo, unsignedUnshieldedInputs } from './send-recipe.js';

/*
 * The send engine's steps in order: balance and ask, sign and prove, write down, submit and watch the chain.
 * Each returns what the next needs, or null once it has told the screen why the payment stopped.
 */

/** How long a silent submission is given before the screen says the outcome is not known yet. */
export const SUBMIT_QUIET_MS = 45_000;

/** One send's own state: what it tells the screen, its clock, the person's choice and the watch on the chain. */
export interface SendRun {
  readonly tell: (state: SendState) => void;
  readonly enterStage: (stage: SendStage) => void;
  readonly leaveStages: () => void;
  readonly stopWatching: () => void;
  readonly choice: () => Promise<'confirm' | 'cancel'>;
  readonly decideAs: (choice: 'confirm' | 'cancel') => void;
  readonly detach: () => void;
  readonly detached: () => boolean;
  readonly watching: () => boolean;
  readonly watchEvery: (ask: () => void, everyMs: number) => void;
}

/** The state one send keeps while it runs. */
export function sendRun(onState: (state: SendState) => void): SendRun {
  let detached = false;
  let decided: 'confirm' | 'cancel' | null = null;
  let decide: ((choice: 'confirm' | 'cancel') => void) | null = null;

  /* The watch on the chain, from the moment the outcome is not known until an answer or the screen leaving;
   * the stored record keeps the question for the home screen either way. */
  let watcher: ReturnType<typeof setInterval> | null = null;
  const stopWatching = (): void => {
    if (watcher) {
      clearInterval(watcher);
      watcher = null;
    }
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
    decideAs: (choice) => {
      decided = choice;
      decide?.(choice);
    },
    detach: () => {
      detached = true;
      leaveStages();
      stopWatching();
    },
    detached: () => detached,
    watching: () => watcher !== null,
    watchEvery: (ask, everyMs) => {
      watcher = setInterval(ask, everyMs);
    }
  };
}

/** What the first step hands on: a balanced recipe the person said yes to. */
export interface Confirmed {
  readonly facade: WalletFacade;
  readonly recipe: BalancingRecipe;
  readonly facts: SendFacts;
  readonly ttl: Date;
}

/** Reads the transaction the coins were booked for; a read that throws releases the booking, as nothing was sent. */
const readOrRelease = async <T>(
  facade: WalletFacade,
  booked: Parameters<WalletFacade['revert']>[0],
  read: () => T
): Promise<T> => {
  try {
    return read();
  } catch (e) {
    await facade.revert(booked).catch(() => {
      /* release is best effort; the refusal still tells */
    });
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

/** Balances the payment, reads back what it will do and asks the person; null when it was refused or cancelled. */
export async function balancedAndConfirmed(run: SendRun, doors: SendDoors, plan: SendPlan): Promise<Confirmed | null> {
  const { tell, enterStage, leaveStages } = run;
  /* A person who believes a payment failed sends it again: while the same recipient and amount is unresolved,
   * the payment is refused before any wallet is reached. */
  if (doors.pending?.duplicateUnresolved(recipientBech32(plan.recipient), plan.stars)) {
    tell({
      name: 'refused',
      message:
        'You already sent this exact payment, to the same person for the same amount, and its result is not known ' +
        'yet. Sending it again could pay twice. This wallet is watching the first one and it shows on the home ' +
        'screen. When it shows as sent or failed, you can send this payment again.'
    });
    return null;
  }

  /* STARTING — what does this wallet hold, right now? */
  enterStage('starting');
  const facade = await doors.facade();
  const before = await facade.waitForSyncedState();
  const now = facade.clock.now();
  const nightBefore =
    plan.recipient.kind === 'unshielded'
      ? (before.unshielded.balances[nativeToken().raw] ?? 0n)
      : (before.shielded.balances[shieldedToken().raw] ?? 0n);
  const dustBefore = before.dust.balance(now);

  /* The confirmation is read from the recipe the facade builds and balances. */
  enterStage('balancing');
  const output = outputOf(plan);
  /* A transaction not on chain past its TTL can never land, which is what lets an unknown outcome end as a fact. */
  const ttl = new Date(facade.clock.now().getTime() + (doors.ttlMs ?? 60 * 60 * 1000));
  const recipe = await facade.transferTransaction([output], { ttl });

  /* READ BACK what will actually happen. */
  const feeSpecks = await readOrRelease(facade, recipe, () => feeFromRecipe(recipe));
  let stars = plan.stars;
  let readBack: SendFacts['readBack'] = 'builder-input';
  if (plan.recipient.kind === 'unshielded') {
    const to = plan.recipient.hex;
    stars = await readOrRelease(facade, recipe, () => unshieldedStarsTo(recipe, to));
    readBack = 'transaction';
    /* A transaction that does not pay what the plan said is a defect in this wallet, and no person is asked to
     * approve it. */
    if (stars !== plan.stars) {
      await facade.revert(recipe).catch(() => {
        /* release is best effort */
      });
      tell({
        name: 'refused',
        message:
          'the transaction this wallet built does not pay what was asked: ' +
          `the form said ${plan.stars} STARs and the transaction says ${stars}. ` +
          'That is a defect in this wallet, nothing was sent, and no money moved.'
      });
      return null;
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

  /* Nothing is signed, proved or sent yet, so cancelling releases the coins the balancer booked. */
  leaveStages();
  tell({ name: 'confirm', facts });
  const choice = await run.choice();
  if (choice === 'cancel') {
    await facade.revert(recipe).catch(() => {
      /* release is best effort */
    });
    tell({ name: 'cancelled' });
    return null;
  }
  return { facade, recipe, facts, ttl };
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
  { facade, recipe }: Confirmed
): Promise<Proven | null> {
  const { tell, enterStage, leaveStages } = run;
  /* Signed after the person says yes, since a signature is the authorisation, and before proving, since
   * `finalizeRecipe` binds the intent and a bound intent takes no signature. */
  enterStage('signing');
  let signed: BalancingRecipe;
  try {
    signed = await facade.signRecipe(recipe, doors.signSegment());
  } catch (e) {
    leaveStages();
    await facade.revert(recipe).catch(() => {
      /* release is best effort */
    });
    tell({
      name: 'refused',
      message:
        `this payment could not be authorised: ${describeFailure(e)}. ` +
        'Nothing was sent and no money moved; the coins are released.'
    });
    return null;
  }

  /* Counted, not trusted: the simulator accepts an unshielded transfer with no signatures, which the chain refuses,
   * so the wallet checks before spending minutes on a proof. */
  const unsigned = unsignedUnshieldedInputs(signed);
  if (unsigned > 0) {
    leaveStages();
    await facade.revert(recipe).catch(() => {
      /* release is best effort */
    });
    tell({
      name: 'refused',
      message:
        `this wallet built a payment with ${unsigned} unshielded ` +
        `${unsigned === 1 ? 'input that carries' : 'inputs that carry'} no ` +
        'signature, and the chain refuses such a transaction. That is a defect ' +
        'in this wallet. Nothing was sent and no money moved.'
    });
    return null;
  }

  /* A proof that fails is released by the facade itself, so nothing is released here. */
  enterStage('proving');
  let finalized;
  try {
    finalized = await facade.finalizeRecipe(signed);
  } catch (e) {
    leaveStages();
    tell({
      name: 'refused',
      message:
        `the proof could not be built: ${describeFailure(e)}. Nothing was ` +
        'sent and no money moved; the coins are released.'
    });
    return null;
  }

  /* Checked before submission, with every check the facade offers, while nothing moved is still true. */
  try {
    await facade.validateTransaction(finalized, {
      flags: { enforceBalancing: true, verifySignatures: true, enforceLimits: true },
      blockData: signed.blockData ?? recipe.blockData
    });
  } catch (e) {
    leaveStages();
    await facade.revert(finalized).catch(() => {
      /* release is best effort */
    });
    tell({
      name: 'refused',
      message:
        `the finished transaction failed its own pre-flight check: ` +
        `${describeFailure(e)}. It was NOT submitted; nothing moved.`
    });
    return null;
  }
  return { signed, finalized };
}

/** Writes the payment down before the network is touched; false, with the coins released, when it could not be. */
async function writtenDownFirst(
  run: SendRun,
  doors: SendDoors,
  plan: SendPlan,
  { facade, facts }: Pick<Confirmed, 'facade' | 'facts'>,
  finalized: Proven['finalized'],
  identifiers: string[],
  ttlAt: number
): Promise<boolean> {
  const { tell, leaveStages } = run;
  if (doors.pending) {
    try {
      doors.pending.write({
        identifiers,
        kind: plan.recipient.kind,
        recipientBech32: recipientBech32(plan.recipient),
        stars: facts.stars,
        feeSpecks: facts.feeSpecks,
        ttlAt
      });
    } catch (e) {
      leaveStages();
      await facade.revert(finalized).catch(() => {
        /* release is best effort */
      });
      tell({
        name: 'refused',
        message:
          'This payment was not sent because this wallet could not save a record of it first. Without that ' +
          'record nobody could tell later whether the money moved. Nothing moved.',
        details: describeFailure(e)
      });
      return false;
    }
  }
  return true;
}

/** Writes the payment down, submits it and watches the chain until it has an answer. */
export async function submittedAndWatched(
  run: SendRun,
  doors: SendDoors,
  plan: SendPlan,
  { facade, facts, ttl }: Confirmed,
  { finalized }: Proven
): Promise<void> {
  const { tell, enterStage, leaveStages, stopWatching } = run;
  /* From here a transaction can land without this wallet hearing: a failure the wallet SDK finds in no block is told
   * as failed, any other as not known yet, its coins held. */
  enterStage('submitting');
  const quietMs = doors.submitQuietMs ?? SUBMIT_QUIET_MS;
  const identifiers = await readOrRelease(facade, finalized, () => identifiersOf(finalized));
  const ttlAt = ttl.getTime();
  const pendingKey = identifiers[0] ?? '';
  if (!(await writtenDownFirst(run, doors, plan, { facade, facts }, finalized, identifiers, ttlAt))) return;

  /* Once the outcome is not known, the chain is asked by identifier until it answers or the TTL has passed;
   * leaving the screen stops only this watcher, and the home screen carries on. */
  const settleMargin = doors.settleMarginMs ?? TTL_SETTLE_MARGIN_MS;
  const sendFacts = facts;
  const settleAs = (outcome: PendingOutcome, details?: string): void => {
    stopWatching();
    leaveStages();
    try {
      doors.pending?.settle(pendingKey, outcome);
    } catch {
      /* the state below still tells */
    }
    if (outcome.name === 'sent') {
      tell({ name: 'sent', txId: pendingKey, facts: sendFacts });
    } else {
      tell({
        name: 'failed',
        identifiers,
        facts: sendFacts,
        message: outcome.reason.charAt(0).toUpperCase() + outcome.reason.slice(1),
        ...(details === undefined ? {} : { details })
      });
    }
  };
  const startWatching = (): void => {
    if (run.watching() || run.detached() || !doors.transactionStatus) return;
    let asking = false;
    run.watchEvery(() => {
      if (asking) return;
      asking = true;
      void (async () => {
        let answer: ChainAnswer | null = null;
        for (const identifier of identifiers) {
          try {
            const found = await doors.transactionStatus!(identifier);
            if (found.found) {
              answer = found;
              break;
            }
            answer ??= found;
          } catch {
            /* silence is not an answer; ask again next round */
          }
        }
        if (answer !== null && run.watching()) {
          const outcome = outcomeOfAnswer({ ttlAt }, answer, Date.now(), settleMargin);
          if (outcome) settleAs(outcome);
        }
      })().finally(() => {
        asking = false;
      });
    }, doors.watchEveryMs ?? 15_000);
  };

  const submitted = facade.submitTransaction(finalized);
  const quiet = setTimeout(() => {
    tell({
      name: 'unknown',
      identifiers,
      facts: sendFacts,
      stillWaiting: true,
      message:
        `The network has not answered in ${Math.round(quietMs / 1000)} seconds. The payment was handed over and ` +
        'may still go through. This wallet keeps checking and will show the result here and on the home screen, ' +
        'even if you close this page. Do not send this payment again: the wallet will refuse it until the result ' +
        'is known.'
    });
    startWatching();
  }, quietMs);
  try {
    const txId = await submitted;
    clearTimeout(quiet);
    stopWatching();
    leaveStages();
    try {
      doors.pending?.settle(pendingKey, { name: 'sent', at: Date.now() });
    } catch {
      /* told below */
    }
    tell({ name: 'sent', txId, facts: sendFacts });
  } catch (e) {
    clearTimeout(quiet);
    const rejection = submissionRejectionOf(e);
    if (SubmissionFailure.$is('NotIncluded')(classifySubmissionFailure(rejection))) {
      const back = e === rejection && (await releasedByTheWallet(facade, identifiers));
      settleAs({ name: 'failed', at: Date.now(), reason: notIncludedWords(rejection, back) }, describeFailure(e));
      return;
    }
    tell({
      name: 'unknown',
      identifiers,
      facts: sendFacts,
      stillWaiting: true,
      message:
        'This payment was handed to the network, but no answer came back. Whether the money moved is not known ' +
        'yet. The money for this payment stays held in this wallet until the answer is known, so your balance may ' +
        'leave it out for now. This wallet keeps checking with the network until it knows, and the payment stays on ' +
        'the home screen either way. Do not send this payment again: the wallet will refuse it while this one is ' +
        'waiting for its answer.',
      details: describeFailure(e)
    });
    startWatching();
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
    ? 'This wallet could not reach the network, so the payment was never sent and nothing moved.'
    : 'The network did not accept this payment, so nothing moved.';
  return back
    ? `${what} The money is back in this wallet.`
    : `${what} The money for it stays held in this wallet until the network's final answer is known, so your ` +
        'balance may leave it out for now.';
}
