/**
 * A fee added to a transaction that its owner sends: how long the payer may take, until when the transaction can land,
 * and when the payer's DUST is released.
 */
import type { FeeAdded } from 'vaults-core/core/ledger.js';
import { NothingWasSent, saysNothingWasSent } from 'vaults-core/core/nothing-was-sent.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import type { SubmittedTransaction } from 'vaults-core/midnight/account-deploy.js';
import { deadlineOf } from 'vaults-core/midnight/intent-lifetime.js';
import type { FeePayer } from 'vaults-core/midnight/ledger.js';
import { A_PAYER_ANSWERS_WITHIN_MS, ASK_THE_CHAIN_AGAIN_MS, withinItsTime } from 'vaults-core/midnight/payer-time.js';
import { serializedOf } from 'vaults-core/midnight/serialized-bytes.js';
import { FeeMayBeSetAside, FeeNotPaid } from 'vaults-core/midnight/sponsor.js';
import { readFinishedTransaction } from 'vaults-core/wiring/proven-submission.js';

/** How far ahead a transaction handed back with its fee may land. It is short because its owner sends it at once. */
export const HANDED_BACK_FOR_MS = 4 * 60_000;

// The DUST booked for a handed-back transaction is settled by what the chain shows, not by the clock: released only
// when the payer's own read says it can no longer land, so DUST it may still spend is never marked free.
export const settledByTheChain = (payer: FeePayer, finalised: unknown, deadline: Date): void => {
  const { landed, release } = payer;
  if (landed === undefined || release === undefined) return;
  const ask = (wait: number): void => {
    const t = setTimeout(
      () => {
        void landed
          .call(payer, finalised, deadline)
          .catch(() => {
            /* a read that fails says nothing either way: asked again */
            return null;
          })
          .then(async (shown) => {
            if (shown === true) return;
            if (shown === false) {
              try {
                await release.call(payer, finalised);
                return;
              } catch {
                /* asked again below */
              }
            }
            ask(ASK_THE_CHAIN_AGAIN_MS);
          });
      },
      Math.max(0, wait)
    );
    t.unref?.();
  };
  ask(deadline.getTime() - Date.now());
};

/*
 * The payer's answer, written out and read back, so that only bytes the ledger reads as a finished transaction are
 * passed on.
 */
const answered = async (finalised: unknown): Promise<FeeAdded> => {
  const tx = serializedOf(finalised);
  if (tx === null) throw new Error('the fee payer answered something that is not a transaction');
  const submitBy = deadlineOf(await readFinishedTransaction(tx));
  if (submitBy === null) throw new Error('the paid transaction names no deadline');
  return { tx, submitBy };
};

/**
 * Until when a fee asked for now stays valid: a short while, and never past the deadline of the transaction it pays
 * for.
 */
export const feeDeadlineFor = (finished: SubmittedTransaction, now: number): Date => {
  const landsBy = deadlineOf(finished) ?? now;
  if (landsBy <= now) throw new NothingWasSent('this transaction is past its deadline, so no fee was added to it.');
  return new Date(Math.min(now + HANDED_BACK_FOR_MS, landsBy));
};

/**
 * Asks a payer and waits no longer than the payer's own time limit. When the wait ends first, the request is told that
 * nobody is waiting any more.
 */
export const askedInItsTime = async <T>(
  payer: FeePayer,
  deadline: Date,
  ask: (asked: AbortSignal) => Promise<T>
): Promise<T> => {
  const gaveUp = new AbortController();
  return withinItsTime(ask(gaveUp.signal), payer.answersWithinMs ?? A_PAYER_ANSWERS_WITHIN_MS, () => {
    gaveUp.abort();
    const busy = 'the fee payer is busy: it has not answered in time. Nothing was sent.';
    throw new FeeMayBeSetAside(busy, undefined, deadline.getTime());
  });
};

/**
 * One finished transaction with a payer's fee added. The DUST booked for it is settled by the chain even if nobody is
 * waiting any more. @throws marked as nothing sent, since nothing here submits.
 */
export async function feePaidBy(
  payer: FeePayer,
  finished: SubmittedTransaction,
  deadline: Date,
  asked: AbortSignal
): Promise<FeeAdded> {
  if (asked.aborted) throw new FeeNotPaid('the fee payer was not asked: nobody waits for this fee any more.');
  let finalised: unknown;
  try {
    ({ finalised } = await payer.addFeeToHandBack(finished, deadline));
  } catch (e) {
    /* A payer that refused this transaction keeps its own words; anything else says the fee was not paid. */
    throw saysNothingWasSent(e) ? e : new FeeNotPaid(messageOf(e), e);
  }
  settledByTheChain(payer, finalised, deadline);
  try {
    return await answered(finalised);
  } catch (e) {
    const unread = `the paid transaction could not be read (${messageOf(e)}). Nothing was sent.`;
    throw new FeeMayBeSetAside(unread, e, deadline.getTime());
  }
}
