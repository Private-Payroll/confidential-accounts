/** The governance life devices set deadlines by is the one the account enforces. */
import { CLOCK_AHEAD_SECONDS, GOVERNANCE_LIFE_SECONDS } from 'vaults-core/core/proposal-filing.js';
import { RECOVERY_WINDOW_RANGE } from 'vaults-core/midnight/recovery-window-record.js';
import { describe, expect, it } from 'vitest';

import { pureCircuits } from '../managed/contract/index.js';

describe("the devices' governance life", () => {
  /* RED WHEN: the account's governanceLife() changes and the devices' constant does not. */
  it("is the account's governanceLife()", () => {
    expect(BigInt(GOVERNANCE_LIFE_SECONDS)).toBe(pureCircuits.governanceLife());
  });

  /* RED WHEN: a recovery window may be longer than the account's governanceLife() less the devices' clock margin. */
  it("caps the recovery window at the account's governanceLife() less the clock margin", () => {
    expect(BigInt(RECOVERY_WINDOW_RANGE.longest)).toBe(pureCircuits.governanceLife() - BigInt(CLOCK_AHEAD_SECONDS));
  });
});
