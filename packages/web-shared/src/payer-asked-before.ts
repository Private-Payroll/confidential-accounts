/** Whether a fee payer is asked again for a transaction this device keeps, and what its record says of the last one. */
import { FEE_LIFETIME_MS } from 'vaults-core/midnight/intent-lifetime.js';

import { timeShown } from './vault-step-reads.js';

/** What a kept record says of the fee payer: when a fee it may have added ends, or when it said it can pay again, epoch ms. */
export interface PayerAskedBefore {
  readonly feeUntil?: number;
  readonly payerFreeAt?: number;
}

/** What the person is told in place of the fee payer's answer while a fee it added earlier may still land. */
const PAYER_ASKED_ALREADY =
  'the fee payer was asked a few minutes ago to pay for this same transaction, and a fee it added may still be used';

/** Why a kept transaction's payer is not asked again yet, by a block's time: a fee it may have added, or the time it named. */
export const whyNoPayerIsAsked = (p: PayerAskedBefore, blockTime: number): string | undefined => {
  if (p.feeUntil !== undefined && blockTime <= p.feeUntil) return PAYER_ASKED_ALREADY;
  if (p.payerFreeAt !== undefined && blockTime <= p.payerFreeAt)
    return `the fee payer said it can pay for you again at ${timeShown(p.payerFreeAt)}`;
  return undefined;
};

/** When a fee added at `now`, the chain's time, ends at the latest; the transaction's own end when that time is not known. */
const aFeeEndsBy = (now: number | null, landsBy: number): number =>
  now === null ? landsBy : Math.min(now + FEE_LIFETIME_MS, landsBy);

/** What a send writes on a kept `record` as its fee payer is asked: when a fee it may add ends, or when it can pay again,
 * in place of what a payer said before. `asked` answers whether one was asked. */
export function payerKeptOn<R extends PayerAskedBefore>(
  record: R,
  doors: {
    readonly landsBy: number;
    readonly chainTime: () => Promise<number | null>;
    readonly keep: (record: Omit<R, keyof PayerAskedBefore> & PayerAskedBefore) => Promise<void>;
  }
) {
  const { feeUntil: _fee, payerFreeAt: _free, ...unasked } = record;
  let asked = false;
  return {
    asked: () => asked,
    feeAdded: async (ends: number | null): Promise<void> => {
      await doors.keep({ ...unasked, feeUntil: ends ?? aFeeEndsBy(await doors.chainTime(), doors.landsBy) });
      asked = true;
    },
    payerSaidNo: async (again: number | null): Promise<void> =>
      doors.keep(again === null ? unasked : { ...unasked, payerFreeAt: again })
  };
}
