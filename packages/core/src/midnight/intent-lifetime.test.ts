/** How long a built transaction, and a fee added to one, may wait, and when neither can land any more. */
import { Intent, Transaction } from '@midnightntwrk/ledger-v9';
import { describe, expect, it } from 'vitest';

import {
  A_STEP_IS_BUILT_AGAIN_BELOW_MS,
  canNoLongerLand,
  deadlineOf,
  INTENT_LIFETIME_MS,
  LANDS_BY_MARGIN_MS
} from './intent-lifetime.js';

describe('HOW MUCH LIFE A BUILT TRANSACTION MUST STILL HAVE TO BE SENT', () => {
  const MIN = 60_000;
  /* RED WHEN: the lifetime a builder stamps, or the line drawn inside it, is changed without this being looked at again. */
  it('is built for thirty minutes, and built again below seventeen left', () => {
    expect(INTENT_LIFETIME_MS).toBe(30 * MIN);
    expect(A_STEP_IS_BUILT_AGAIN_BELOW_MS).toBe(17 * MIN);
  });
});

describe('UNTIL WHEN A TRANSACTION CAN LAND', () => {
  const at = (ms: number) => Intent.new(new Date(ms));

  it('is the earliest deadline among its parts, and none where it carries no part', () => {
    const two = Transaction.fromParts('undeployed', undefined, undefined, at(9_000_000)).addIntent(
      { tag: 'random' },
      at(5_000_000)
    );
    /* RED WHEN: a later part's deadline is taken, so a transaction already dead is waited for or sent. */
    expect(deadlineOf(two)).toBe(5_000_000);
    expect(deadlineOf(Transaction.fromParts('undeployed'))).toBeNull();
  });

  it("is past only once a block's time is past it by the margin", () => {
    /* RED WHEN: a transaction is given up while a block could still take it. */
    expect(canNoLongerLand(1_000, 1_000 + LANDS_BY_MARGIN_MS)).toBe(false);
    expect(canNoLongerLand(1_000, 1_001 + LANDS_BY_MARGIN_MS)).toBe(true);
  });
});
