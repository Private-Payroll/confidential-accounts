/** The words of a wallet as a person types them back from paper. */
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { describe, expect, it } from 'vitest';

import { firstUnknownWord, identityFromSecret, secretFromWords, wordsFromSecret } from './derivation.js';

/** A valid phrase of BIP-39's own test vectors, half as long as a wallet's. */
const TWELVE = 'legal winner thank year wave sausage worth useful legal winner thank yellow';

describe('the words typed back', () => {
  it('open the same wallet, however they are spaced and written', () => {
    const secret = secretFromWords(TEST_MNEMONIC);
    /* A comparison that prints nothing of either when it fails. */
    const same = (typed: string): boolean => secretFromWords(typed).every((byte, i) => byte === secret[i]);
    expect(same(`  ${TEST_MNEMONIC.toUpperCase().replaceAll(' ', '\n ')} `)).toBe(true);
  });

  it('are refused by their number before anything else', () => {
    /* RED WHEN: a phrase of twelve is taken for a wallet, whose pieces could then never rebuild it. */
    expect(() => secretFromWords(TWELVE)).toThrow(expect.objectContaining({ code: 'wrong-word-count' }));
    expect(() => secretFromWords('')).toThrow(expect.objectContaining({ code: 'wrong-word-count' }));
  });

  it('are refused when each is a word and they do not belong together', () => {
    const [first = '', second = '', ...rest] = TEST_MNEMONIC.split(' ');
    const turned = first === second ? ['zoo', second, ...rest] : [second, first, ...rest];
    expect(() => secretFromWords(turned)).toThrow(expect.objectContaining({ code: 'not-a-recovery-phrase' }));
  });
});

describe('a word that is on no list', () => {
  it('is named by its number, with the word it is nearest to', () => {
    /* RED WHEN: a person is told that something is wrong in 24 words, and not where. */
    expect(firstUnknownWord('legal winner leter year zzzzzz')).toEqual({ at: 3, typed: 'leter', nearest: 'letter' });
    expect(firstUnknownWord('legal zzzzzzzzz')).toEqual({ at: 2, typed: 'zzzzzzzzz', nearest: null });
    expect(firstUnknownWord('  LEGAL winner ')).toBeNull();
    expect(firstUnknownWord('')).toBeNull();
  });
});

it('no wallet in memory carries its words', () => {
  /* RED WHEN: every open wallet keeps the spare key to itself in memory. */
  expect('words' in identityFromSecret(secretFromWords(TEST_MNEMONIC))).toBe(false);
  expect(wordsFromSecret(secretFromWords(TEST_MNEMONIC)).length).toBe(24);
});
