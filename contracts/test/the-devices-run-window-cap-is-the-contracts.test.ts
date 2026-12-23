/** The run window cap devices refuse a raise by is the one the account enforces. */
import { RUN_WINDOW_CAP_SECONDS } from 'vaults-core/core/proposal-filing.js';
import { describe, expect, it } from 'vitest';

import { pureCircuits } from '../managed/contract/index.js';

describe("the devices' run window cap", () => {
  /* RED WHEN: the account's runWindowCap() changes and the devices' constant does not. */
  it("is the account's runWindowCap()", () => {
    expect(BigInt(RUN_WINDOW_CAP_SECONDS)).toBe(pureCircuits.runWindowCap());
  });
});
