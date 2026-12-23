/** A month written without its leading zero is read as the pay period it names when finding the first day not yet raised. */
import { describe, expect, it } from 'vitest';

import { firstDayNotRaised } from './person-record.js';

describe('THE FIRST DAY NOT RAISED', () => {
  // RED WHEN the months past draft are compared as text, so a one-digit month sorts after month ten.
  it('follows the latest month by period when one month is written without its leading zero', () => {
    expect(firstDayNotRaised(['2026-9', '2026-10'])).toBe('2026-11-01');
    expect(firstDayNotRaised(['2026-10', '2026-9'])).toBe('2026-11-01');
    expect(firstDayNotRaised(['2026-9'])).toBe('2026-10-01');
  });
});
