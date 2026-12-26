/** DUST set aside for a fee is let go only once the chain says the transaction can no longer land, asked until it says. */
import type { FeePayer } from 'vaults-core/midnight/ledger.js';
import { ASK_THE_CHAIN_AGAIN_MS } from 'vaults-core/midnight/payer-time.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { aLaneThrough } from '../server/company-vaults.test-support.js';
import { finishedUntil, inAnHour } from './a-finished-transaction.test-support.js';
import { HANDED_BACK_FOR_MS } from './handed-back-fee.js';

type Shown = boolean | null | Error;

/** A payer that adds a fee, whose chain answers `shown` one after another and whose releases fail `failing` times. */
const paying = (shown: Shown[], failing = 0) => {
  const heard = { asked: 0, released: 0 };
  let toFail = failing;
  const payer: FeePayer = {
    addFeeToHandBack: async (tx) => ({ finalised: tx }),
    landed: async () => {
      const now = shown[Math.min(heard.asked, shown.length - 1)]!;
      heard.asked += 1;
      if (now instanceof Error) throw now;
      return now;
    },
    release: async () => {
      heard.released += 1;
      if (toFail > 0) {
        toFail -= 1;
        throw new Error('the wallet did not let it go');
      }
    }
  };
  return { payer, heard };
};

/** One fee paid by `payer`, and the clock moved to just past the last moment its transaction can land. */
const paidAndPastItsTime = async (payer: FeePayer) => {
  await aLaneThrough(payer).feeAddedTo('acc_1', 'a call', finishedUntil(inAnHour()));
  await vi.advanceTimersByTimeAsync(HANDED_BACK_FOR_MS + 1);
};
const again = () => vi.advanceTimersByTimeAsync(ASK_THE_CHAIN_AGAIN_MS + 1);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('DUST SET ASIDE FOR A FEE HANDED BACK', () => {
  it('is let go once, when the chain says its transaction can no longer land, and not before its time is up', async () => {
    const { payer, heard } = paying([false]);
    await aLaneThrough(payer).feeAddedTo('acc_1', 'a call', finishedUntil(inAnHour()));
    await vi.advanceTimersByTimeAsync(HANDED_BACK_FOR_MS - 1_000);
    /* RED WHEN: the chain is asked, or DUST let go, while the transaction may still land. */
    expect(heard).toEqual({ asked: 0, released: 0 });
    await vi.advanceTimersByTimeAsync(1_001);
    /* RED WHEN: a booking is never settled, and the payer's DUST stays set aside for good. */
    expect(heard).toEqual({ asked: 1, released: 1 });
    await again();
    expect(heard).toEqual({ asked: 1, released: 1 });
  });

  it('is never let go when the chain shows the transaction', async () => {
    const { payer, heard } = paying([true]);
    await paidAndPastItsTime(payer);
    await again();
    expect(heard).toEqual({ asked: 1, released: 0 });
  });

  it('is kept while the chain does not say, and the chain is asked again until it does', async () => {
    const { payer, heard } = paying([null, new Error('the indexer is down'), false]);
    await paidAndPastItsTime(payer);
    /* RED WHEN: an answer that says nothing, or a read that failed, is taken for a transaction that never landed. */
    expect(heard).toEqual({ asked: 1, released: 0 });
    await again();
    expect(heard).toEqual({ asked: 2, released: 0 });
    await again();
    expect(heard).toEqual({ asked: 3, released: 1 });
  });

  it('is let go again when letting it go failed', async () => {
    const { payer, heard } = paying([false], 1);
    await paidAndPastItsTime(payer);
    /* RED WHEN: a release that failed is taken as done. */
    await again();
    expect(heard).toEqual({ asked: 2, released: 2 });
  });
});
