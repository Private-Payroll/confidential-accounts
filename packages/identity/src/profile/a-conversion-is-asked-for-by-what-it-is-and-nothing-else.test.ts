import { describe, expect, it } from 'vitest';

import { readOutcome } from './act-channel.js';
import { ACT_INTENTS } from './act-intents.js';
import { CONVERSION_STATES, CONVERSION_STOPS, conversionTold } from './act-intents-converter.js';
import { parseAsk, RequestError } from './request.js';

/** A page names the public token, the amount and its own number for the payment, and never who is paid. */

const NOW = 1_755_000_000_000;
const ORIGIN = 'https://convert.pay.example';
const CONVERSIONS = ['wrap', 'unwrap'] as const;
const FIELDS = { token: '11'.repeat(32), amount: '300', payment: 'ab'.repeat(32), lookAgain: 'no' };

const asked = (intent: Record<string, unknown>) =>
  parseAsk(
    {
      schema: 'midnight-identity/disclosure-request/v1',
      kind: 'act',
      requester: { name: 'Token Converter', rdns: 'example.pay.convert' },
      purpose: 'To make your token private.',
      nonce: 'n1',
      expiresAt: NOW + 20 * 60_000,
      intent
    },
    ORIGIN,
    NOW
  );
const refusal = (intent: Record<string, unknown>): string => {
  try {
    asked(intent);
  } catch (e) {
    if (e instanceof RequestError) return e.code;
    throw e;
  }
  return 'accepted';
};

describe.each(CONVERSIONS)('an ask to %s', (name) => {
  it('is read as its four fields, and asks no service for anything', () => {
    for (const lookAgain of ['yes', 'no']) {
      const read = asked({ name, ...FIELDS, lookAgain });
      expect(read.kind === 'act' && read.intent).toEqual({ name, fields: { ...FIELDS, lookAgain } });
    }
    expect(ACT_INTENTS[name].calls).toEqual([]);
  });

  it('is refused with anything beside them, or without one', () => {
    /* RED WHEN: a page can say who is paid, or is let think that this wallet took it from the page. */
    for (const extra of ['to', 'recipient', 'address', 'transaction', 'account', 'path']) {
      expect(refusal({ name, ...FIELDS, [extra]: 'x' }), extra).toBe('not-an-act');
    }
    for (const field of Object.keys(FIELDS)) {
      const short = Object.fromEntries(Object.entries({ name, ...FIELDS }).filter(([key]) => key !== field));
      expect(refusal(short), field).toBe('not-an-act');
    }
  });

  it('is refused where a field is not what it is called', () => {
    const wrong = {
      token: ['AB'.repeat(32), '11', 7],
      amount: ['-1', '1.5', '01', 300],
      payment: ['ab'.repeat(31), 'AB'.repeat(32), 'one', null],
      lookAgain: ['maybe', '', true, null]
    };
    for (const [field, values] of Object.entries(wrong)) {
      for (const value of values) {
        /* RED WHEN: a look is taken for a payment, or a payment for a look, because its word was not read. */
        expect(refusal({ name, ...FIELDS, [field]: value }), `${field} ${String(value)}`).toBe('not-an-act');
      }
    }
  });

  it('ends by telling how it stands and its transaction, and nothing else', () => {
    const told = { state: 'landed', landed: 'cd'.repeat(32) };
    expect(readOutcome(told, name)).toEqual(told);
    expect(readOutcome({ state: 'may-still-land' }, name)).toEqual({ state: 'may-still-land' });
    /* RED WHEN: an end can hand the page an address, an amount or an account. */
    for (const more of ['address', 'to', 'account', 'amount'])
      expect(readOutcome({ ...told, [more]: 1 }, name)).toBeNull();
  });
});

describe('what a page reads of how a payment ended', () => {
  const HASH = 'cd'.repeat(32);

  it('is the state, with its transaction only where it landed', () => {
    for (const state of CONVERSION_STATES)
      expect(conversionTold({ outcome: { state, landed: HASH } })).toEqual({
        state,
        why: null,
        landed: state === 'landed' ? HASH : null
      });
    expect(conversionTold({ outcome: { state: 'landed' } })).toEqual({ state: 'landed', why: null, landed: null });
  });

  it('is that another one is open before that there is no record of this one', () => {
    /* RED WHEN: a page tells a person to start again beside a payment that may still arrive. */
    expect(conversionTold({ outcome: { state: 'no-record' }, code: 'another-open' }).state).toBe('another-open');
  });

  it('is not known where the wallet said no state, or one that nobody listed', () => {
    /* RED WHEN: silence is read as nothing sent. */
    const ends: readonly Parameters<typeof conversionTold>[0][] = [{}, { outcome: {} }, { outcome: { state: 'sent' } }];
    for (const end of ends) expect(conversionTold(end).state).toBe('not-known');
    for (const code of CONVERSION_STOPS) expect(conversionTold({ code }).why).toBe(code);
    expect(conversionTold({ code: 'something-else' }).why).toBeNull();
  });
});
