/** A company's creation recorded with our service, and each transaction of it sent by this wallet, its ending told. */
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
 * Records the creation as it is kept. A deploy our service never held stops here, before any payer: the company would
 * be on the chain at an address our service does not know. Once it held one, nothing stops for it.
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

/* What the person reads of a send that did not land, by what may still happen to it; `left` is its life from now, ms. */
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

/** The creation keeps its own record of what was sent, so nothing more is kept as a fee is asked for. */
const kept = (heldBefore: boolean): CallKept => ({
  heldBefore,
  feeAdded: async () => undefined,
  payerSaidNo: async () => undefined
});

/**
 * Sends one transaction of the creation from this wallet: our service asked for its fee, the person's own DUST after.
 * One that did not land is told by what may still happen, unless `landed` reads on the chain what it was sent for.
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
    await handedOver(over, { tx, call, before: RECORDED_ALREADY, kept: kept(heldBefore) });
  } catch (e) {
    if (e instanceof StepRefused) throw e;
    /* An earlier copy, or this one after all, may be what the chain holds: then the creation goes on. */
    const there = landed().catch(() => {
      /* A chain not read shows nothing landed. */
      return false;
    });
    if (!ctx.signal.aborted && (await there)) return;
    throw notLanded(run, e, handed.over, clock, await lifeLeft(reach, tx, clock));
  }
};
