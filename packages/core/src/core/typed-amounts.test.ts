/** What a person types for an amount: read exactly, refused with the reason, and written back as they would type it. */
import { describe, expect, it } from 'vitest';

import { AmountNotRead, figureOf, parseAmount } from './assets.js';

describe('an amount a person typed', () => {
  it.each([
    ['5,000.00', 6, 'not-a-number'],
    ['1e3', 6, 'not-a-number'],
    ['-1', 6, 'not-a-number'],
    ['1,0000001', 6, 'not-a-number'],
    ['1.0000001', 6, 'too-many-decimals'],
    ['1.5', 0, 'too-many-decimals']
  ])('%s with %d decimals is refused, and why is told apart', (text, decimals, why) => {
    const read = () => parseAmount(text, { symbol: 'XYZ', decimals });
    expect(read).toThrow(AmountNotRead);
    /* RED WHEN: a person who typed a decimal too many is told that it is no number, or the other way round. */
    expect(read).toThrow(expect.objectContaining({ why }));
  });

  it.each([
    [2_500_000n, 6, '2.5'],
    [2_000_000n, 6, '2'],
    [1n, 6, '0.000001'],
    [0n, 6, '0'],
    [100n, 0, '100']
  ])('%d with %d decimals is written %s, and reads back as the same', (value, decimals, text) => {
    /* RED WHEN: the zeros of a count are cut off with those of a fraction, and 100 is written 1. */
    expect(figureOf(value, decimals)).toBe(text);
    expect(parseAmount(text, { symbol: 'XYZ', decimals })).toBe(value);
  });
});
