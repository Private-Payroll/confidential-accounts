/** A records-key answer is read only for the parts the page checks, whatever else it says about itself. */
import { describe, expect, it } from 'vitest';

import { identityFromSecret } from '../keys/derivation.js';
import { committeeKeyFor } from './committee-key.js';
import { readAccountAddress, readCompanyLabel } from './company-label.js';
import { readRecordsKeyAnswer, RECORDS_KEY_ANSWER_SCHEMA } from './records-key.js';

const PAGE = 'https://payroll.example';
const company = readCompanyLabel(`co_${'c1'.repeat(32)}`);
const account = readAccountAddress('a7'.repeat(32));

describe('A RECORDS-KEY ANSWER IS READ ONLY FOR WHAT IT CARRIES', () => {
  it('an answer that calls itself read is still read, and refused for what it lacks', () => {
    if (company === null || account === null) throw new Error('the fixture label or account does not read');
    const answer = {
      schema: RECORDS_KEY_ANSWER_SCHEMA,
      origin: PAGE,
      company,
      account,
      nonce: 'r1',
      ok: true,
      committeeKey: committeeKeyFor(identityFromSecret(new Uint8Array(32).fill(3)), company)
    };
    const read = readRecordsKeyAnswer(answer, {
      atOrigin: PAGE,
      expectingNonce: 'r1',
      company,
      account,
      seat: '5e'.repeat(32)
    });
    // RED WHEN: an answer carrying its own `ok` is handed back as read, its statement and seats never checked.
    expect(read).toEqual({ ok: false, code: 'not-an-answer', says: 'that is not a signed records key.' });
  });
});
