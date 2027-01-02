/** How long a transaction built here, or a fee added to one, may wait to land, and when it can no longer land. */
import type { Bindingish, Proofish, Signaturish, Transaction } from '@midnightntwrk/ledger-v9';

/** The life a built transaction's intents are stamped with, from the builder's clock. */
export const INTENT_LIFETIME_MS = 30 * 60_000;

/**
 * The longest time a fee added to a finished transaction stays valid. It never outlasts the transaction it pays for.
 */
export const FEE_LIFETIME_MS = 20 * 60_000;

/** A transaction that no block shows is taken as never landing once a block's time is this far past its deadline. */
export const LANDS_BY_MARGIN_MS = 5 * 60_000;

/**
 * The least life a built transaction must have left to be sent at all, which leaves time for the send and for clocks
 * that differ.
 */
const A_STEP_NEEDS_LEFT_MS = 15 * 60_000;

/** Below this much life left, the device builds a step again before sending it. */
export const A_STEP_IS_BUILT_AGAIN_BELOW_MS = A_STEP_NEEDS_LEFT_MS + 2 * 60_000;

/**
 * Until when a transaction can land: the earliest deadline among its intents, epoch ms.
 *
 * @param tx The ledger's transaction.
 * @returns The deadline, or null when it carries no intent or one names none.
 */
export function deadlineOf<S extends Signaturish, P extends Proofish, B extends Bindingish>(
  tx: Pick<Transaction<S, P, B>, 'intents'>
): number | null {
  const ttls = [...(tx.intents?.values() ?? [])].map((intent) => intent.ttl.getTime());
  return ttls.length === 0 || !ttls.every(Number.isFinite) ? null : Math.min(...ttls);
}

/**
 * Whether a transaction no block shows can no longer land.
 *
 * @param landsBy Its deadline, epoch ms.
 * @param blockTime The time of a block read before the transaction was looked for, epoch ms; never a device's clock.
 */
export const canNoLongerLand = (landsBy: number, blockTime: number): boolean =>
  blockTime > landsBy + LANDS_BY_MARGIN_MS;

/** The time a person is told a transaction may still land until. `canNoLongerLand` is true for any block after it. */
export const mayLandUntil = (landsBy: number): number => landsBy + LANDS_BY_MARGIN_MS;
