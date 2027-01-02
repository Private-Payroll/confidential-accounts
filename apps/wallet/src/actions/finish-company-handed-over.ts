/** Records a company's creation with our service and sends each of its transactions from this wallet. */
import type { CreationUpdate } from 'midnight-identity/profile/contract-keys';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { canNoLongerLand, mayLandUntil } from 'vaults-core/midnight/intent-lifetime.js';
import { type CallKept, type ChainCall, handedOver, RECORDED_ALREADY } from 'vaults-web-shared/hand-over.js';
import { takenOrThrown } from 'vaults-web-shared/service-asks.js';

import { StepRefused } from './definition.js';
import { lifeLeft } from './finish-company-built.js';
import { why } from './finish-company-founding.js';
import { type BuiltCreation, type Clock, CLOCK_OFF_MS, type CreationRun, keptAs } from './finish-company-run.js';
import { handOverMarked, handOverOfAStep } from './hand-over-in-the-wallet.js';

/** Hands our service the deploy and its later steps to keep; why it did not, or null once it says it did. */
const notRecorded = async <K, I, U extends CreationUpdate>(
  { ctx, f }: CreationRun<K, I, U>,
  c: BuiltCreation
): Promise<string | null> => {
  try {
    if (ctx.creation === undefined) throw new Error('this window reaches no service');
    takenOrThrown(
      await ctx.creation.recorded(f.creation.accountId, { deploy: c.deploy.tx, inserts: c.signed.map((s) => s.tx) })
    );
    return null;
  } catch (e) {
    return messageOf(e);
  }
};

/**
 * Records the creation with our service before any payer is asked. If it never held this deploy, the action stops, as
 * the company would be at an address the service does not know; once it has held one, a failure stops nothing.
 */
export const recordedWithUs = async <K, I, U extends CreationUpdate>(
  run: CreationRun<K, I, U>,
  c: BuiltCreation,
  copy: { readonly onTheChain: boolean; readonly carriedAgain: boolean }
): Promise<void> => {
  const refused = await notRecorded(run, c);
  if (refused === null) {
    run.press.newestUnrecorded = false;
    if (!c.recorded) await keptAs(run, { ...c, recorded: true });
    return;
  }
  if (copy.onTheChain) return;
  if (!c.recorded) throw new StepRefused(why('not-recorded', { says: refused }));
  if (copy.carriedAgain) run.press.newestUnrecorded = true;
};

/*
 * The words for a send that did not land, by what may still happen to it. `left` is how long it can still land, in ms.
 */
const notLanded = <K, I, U extends CreationUpdate>(
  run: CreationRun<K, I, U>,
  e: unknown,
  handed: boolean,
  clock: Clock,
  left: number
): StepRefused => {
  const says = messageOf(e).replace(/\.\s*$/u, '');
  if (handed && run.press.newestUnrecorded && !canNoLongerLand(left, 0)) {
    const minutes = Math.max(1, Math.ceil(mayLandUntil(left) / 60_000));
    return new StepRefused(why('may-be-sent-unrecorded', { says, minutes }));
  }
  if (Math.abs(clock.skew) > CLOCK_OFF_MS) {
    const minutes = Math.round(Math.abs(clock.skew) / 60_000);
    return new StepRefused(why(clock.skew > 0 ? 'clock-behind' : 'clock-ahead', { says, minutes }));
  }
  return new StepRefused(why(handed ? 'may-be-sent' : 'not-sent', { says }));
};

/** Nothing more is saved when a fee is asked for, because the creation already records what was sent. */
const kept = (heldBefore: boolean): CallKept => ({
  heldBefore,
  feeAdded: async () => undefined,
  payerSaidNo: async () => undefined
});

/**
 * Sends one transaction of the creation from this wallet. Our service is asked for the fee first, then the person's own
 * DUST. `landed` reads the chain before the person is asked for a fee, and before they are told that it did not land.
 */
export const sentFromHere = async <K, I, U extends CreationUpdate>(
  run: CreationRun<K, I, U>,
  tx: string,
  call: ChainCall,
  clock: Clock,
  landed: () => Promise<boolean>
): Promise<void> => {
  const { ctx, f, reach, press } = run;
  const chain = reach.ownWallet === undefined ? {} : { ownWallet: reach.ownWallet };
  const handed = { over: false };
  const step = { company: f.creation.accountId, chain, now: reach.now };
  const over = handOverMarked(handOverOfAStep(ctx, step), handed);
  const heldBefore = press.mayHaveGone && call.kind !== 'account-call';
  try {
    await handedOver(over, { tx, call, before: RECORDED_ALREADY, kept: kept(heldBefore), shown: landed });
  } catch (e) {
    if (e instanceof StepRefused) throw e;
    /* An earlier copy, or this one after all, may be on the chain already. Then the creation goes on. */
    const there = landed().catch(() => {
      /* A chain not read shows nothing landed. */
      return false;
    });
    if (!ctx.signal.aborted && (await there)) return;
    throw notLanded(run, e, handed.over, clock, await lifeLeft(reach, tx, clock));
  }
};
