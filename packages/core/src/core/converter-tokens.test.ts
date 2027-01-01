import { describe, expect, it } from 'vitest';

import { NIGHT } from './assets.js';
import { readConverterTokens, tokensListedOn } from './converter-tokens.js';
import preprod from './converter-tokens.preprod.json' with { type: 'json' };

/** The shipped token list reads, and what a list is refused for, on lists made here. */

const MARK = { issuer: 'An issuer', how: 'It signed a message', on: '2028-02-29' };
const FIRST = { token: 'a'.repeat(64), name: 'Test Dollar', symbol: 'tUSD', decimals: 6 };
const SECOND = { token: 'b'.repeat(64), name: 'Test Euro', symbol: 'tEUR', decimals: 6 };

const listOf = (...tokens: readonly object[]) => ({ version: 1, networkId: 'preprod', tokens });
const reading =
  (...tokens: readonly object[]) =>
  () =>
    readConverterTokens(listOf(...tokens), 'preprod');

describe('the tokens listed for a network', () => {
  it('reads the shipped preprod list, which names no token yet, so that finding it by its network is not shown here', () => {
    /* RED WHEN: the file that ships is one its own reader refuses. */
    expect(readConverterTokens(preprod, 'preprod')).toEqual(tokensListedOn('preprod'));
    expect(preprod.tokens).toEqual([]);
  });

  it('is empty for a network with no file', () => {
    expect(tokensListedOn('mainnet')).toEqual([]);
    expect(tokensListedOn('toString')).toEqual([]);
  });

  it('keeps a whole mark, and leaves a token without one unmarked', () => {
    const [marked, unmarked] = reading({ ...FIRST, verified: MARK }, SECOND)();
    expect(marked?.verified).toEqual(MARK);
    expect(unmarked?.verified).toBeUndefined();
  });
});

describe('what a list is refused for', () => {
  const badMarks: readonly (readonly [string, unknown])[] = [
    ['no issuer', { how: MARK.how, on: MARK.on }],
    ['a blank issuer', { ...MARK, issuer: ' ' }],
    ['no how', { issuer: MARK.issuer, on: MARK.on }],
    ['an empty how', { ...MARK, how: '' }],
    ['no date', { issuer: MARK.issuer, how: MARK.how }],
    ['a date that is not in the calendar', { ...MARK, on: '2026-02-29' }],
    ['a date written another way', { ...MARK, on: '31-12-2026' }],
    ['a field a mark does not have', { ...MARK, until: '2027-01-01' }],
    ['nothing in place of the mark', null],
    ['a yes in place of the mark', true]
  ];

  it.each(badMarks)('refuses a mark with %s, naming the entry', (_what, verified) => {
    expect(reading(FIRST, { ...SECOND, verified })).toThrow(/entry 2 .*tEUR.*verified/);
  });

  it('refuses a field it does not know, so that a misspelled mark is never read as none', () => {
    expect(reading(FIRST, { ...SECOND, verfied: MARK })).toThrow(/entry 2 .*verfied/);
  });

  it('refuses one token listed twice', () => {
    expect(reading(FIRST, { ...SECOND, token: FIRST.token })).toThrow(/twice/);
  });

  it('refuses one name on two entries, whatever its case or surrounding space', () => {
    expect(reading(FIRST, { ...SECOND, name: ' test DOLLAR ' })).toThrow(/entry 2 .*name/);
  });

  it('refuses one symbol on two entries, whatever its case or surrounding space', () => {
    expect(reading(FIRST, { ...SECOND, symbol: 'TUSD ' })).toThrow(/entry 2 .*symbol/);
  });

  it('refuses NIGHT', () => {
    expect(reading(FIRST, { ...SECOND, token: NIGHT })).toThrow(/entry 2 .*NIGHT/);
  });
});
