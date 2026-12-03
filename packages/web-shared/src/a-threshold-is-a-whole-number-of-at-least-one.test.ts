/**
 * A threshold a device builds into a change is a whole number of at least one: zero, a fraction, a sign, a blank or a word is
 * refused by name before anything is built.
 */
import { describe, expect, it } from 'vitest';

import { thresholdOf } from './governance-payload.js';

describe('THE THRESHOLD A DEVICE BUILDS INTO A CHANGE', () => {
  it('is refused, and nothing is built, when it is zero, a fraction, signed, blank or not a number', () => {
    /* RED WHEN: a change that sets a threshold of zero is built. */
    expect(() => thresholdOf('0')).toThrow(/at least one/u);
    expect(() => thresholdOf('00')).toThrow(/at least one/u);
    for (const typed of ['1.5', '0.5', '-1', '+2', '', ' 2', 'two', '1e1']) {
      /* RED WHEN: a threshold that is not a whole number is built into a change. */
      expect(() => thresholdOf(typed), typed).toThrow(/not a whole number|at least one/u);
    }
  });

  it('is built as the whole number it is, from one up', () => {
    expect(thresholdOf('1')).toBe(1n);
    expect(thresholdOf('3')).toBe(3n);
    expect(thresholdOf('18446744073709551615')).toBe(18446744073709551615n);
  });
});
