/** The wallet sends what it makes, so none of its words says the page or our service does. */
import { describe, expect, it } from 'vitest';

import CONVERSION from './locales/conversion/en.json' with { type: 'json' };
import EN from './locales/en.json' with { type: 'json' };

const THE_PAGE_SENDS =
  /\bto the page to send\b|\b(?:sent|sends?)\b[^.;:]{0,20}\bby (?:the page|our service)\b|\btransaction already with the page\b|\bpayments? (?:and merges )?to send\b/iu;

describe('who sends a transaction, in the words of the wallet', () => {
  it('is never said to be the page or our service', () => {
    /* RED WHEN: a window says a transaction is handed to the page to send, or sent by it, though this wallet sends each one. */
    expect(Object.entries({ ...EN, ...CONVERSION }).filter(([, words]) => THE_PAGE_SENDS.test(words))).toEqual([]);
  });
});
