/** Where one key is enough, read from what a company's account asks for. */
import { describe, expect, it } from 'vitest';

import { oneKeyIn, withoutOne } from './one-key.js';

const MAIN = 'aa'.repeat(32);
const OTHER = 'bb'.repeat(32);
const asks = (approvals: number, vaults: Readonly<Record<string, number>> = {}, policyBar: number | null = null) => ({
  approvals,
  policyBar,
  vaultThresholds: Object.entries(vaults).map(([vault, threshold]) => ({ vault, threshold }))
});

describe('one approval for a vault', () => {
  it('is judged by its own number, and else by the company', () => {
    /* RED WHEN: one approval is enough for a vault and the company's own number hides it. */
    expect([MAIN, OTHER].map((vault) => oneKeyIn(asks(2, { [MAIN]: 1 }), vault))).toEqual(['enough', 'no']);
    expect([MAIN, OTHER].map((vault) => oneKeyIn(asks(1, { [MAIN]: 2 }), vault))).toEqual(['no', 'enough']);
    expect(oneKeyIn(asks(2, { [MAIN]: 1 }), `0x${MAIN.toUpperCase()}`)).toBe('enough');
  });

  it('may not be enough where a policy may ask for more', () => {
    expect(oneKeyIn(asks(1, {}, 2), MAIN)).toBe('maybe');
    expect(oneKeyIn(asks(1, {}, 1), MAIN)).toBe('enough');
  });
});

it('a vault is short without one signer when every seat is needed, by its number or perhaps by a policy', () => {
  expect(withoutOne(asks(1), MAIN, 1)).toBe('short');
  expect(withoutOne(asks(3), MAIN, 3)).toBe('short');
  expect(withoutOne(asks(1), MAIN, 2)).toBe('enough');
  /* RED WHEN: a vault that asks for more than the company does is judged by the company's number. */
  expect(withoutOne(asks(1, { [MAIN]: 2 }), MAIN, 2)).toBe('short');
  /* RED WHEN: what a policy may ask for is left out, since no more than its highest number can be read. */
  expect(withoutOne(asks(1, {}, 2), MAIN, 2)).toBe('maybe-short');
  expect(withoutOne(asks(1, {}, 2), MAIN, 3)).toBe('enough');
});
