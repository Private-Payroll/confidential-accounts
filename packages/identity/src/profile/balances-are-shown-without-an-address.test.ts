import { describe, expect, it } from 'vitest';

import {
  addressesAndBalancesAnswerFor,
  AddressesAndBalancesRefused,
  type BalancesShown,
  readAddressesAndBalancesAnswer,
  readBalancesAnswer
} from './addresses-and-balances.js';
import { type AddressesAndBalancesRequest, parseAsk, RequestError } from './request.js';

/** A page may ask what a person holds without learning where they are paid, and is then never told an address. */

const NOW = 1_755_000_000_000;
const ORIGIN = 'https://convert.pay.example';
const PRIVATE = `mn_shield-addr_test1${'q'.repeat(60)}`;
const expecting = { atOrigin: ORIGIN, expectingNonce: 'ab1' };
const SHOWN: BalancesShown = {
  balances: [
    { token: 'ab'.repeat(32), amount: '7', visibility: 'private' },
    { token: '00'.repeat(32), amount: '12', visibility: 'public' }
  ],
  read: { private: NOW - 5, public: NOW - 3 }
};
const WITH_ADDRESS = { ...SHOWN, addresses: { private: PRIVATE } };

const ask = (more: Record<string, unknown> = { withoutAddress: true }): AddressesAndBalancesRequest => {
  const read = parseAsk(
    {
      schema: 'midnight-identity/disclosure-request/v1',
      kind: 'addresses-and-balances',
      requester: { name: 'Token Converter', rdns: 'example.pay.convert' },
      purpose: 'To list your tokens.',
      nonce: 'ab1',
      expiresAt: NOW + 600_000,
      ...more
    },
    ORIGIN,
    NOW
  );
  if (read.kind !== 'addresses-and-balances') throw new Error('that asks for something else');
  return read;
};
const sent = (answer: unknown): unknown => JSON.parse(JSON.stringify(answer));

describe('an ask for balances without the address', () => {
  it('is read as one, and an ask that does not say so is the one it always was', () => {
    expect(ask().withoutAddress).toBe(true);
    expect('withoutAddress' in ask({})).toBe(false);
  });

  it('says it with true and with nothing else', () => {
    for (const withoutAddress of [false, 'true', 1, null]) {
      /* RED WHEN: a page that meant to leave the address out is asked for with it, or the other way round. */
      expect(() => ask({ withoutAddress })).toThrow(RequestError);
    }
  });
});

describe('its answer', () => {
  it('is the balances as they were shown, and holds no address anywhere', () => {
    const answer = sent(addressesAndBalancesAnswerFor(ask(), SHOWN, NOW));
    expect(readBalancesAnswer(answer, expecting)).toEqual({ ok: true, shown: SHOWN, at: NOW });
    expect(answer).not.toHaveProperty('addresses');
    /* RED WHEN: an address the screen was handed crosses to a page that asked for none. */
    expect(() => addressesAndBalancesAnswerFor(ask(), WITH_ADDRESS, NOW)).toThrow(AddressesAndBalancesRefused);
  });

  it('is taken for that ask alone', () => {
    const without = sent(addressesAndBalancesAnswerFor(ask(), SHOWN, NOW));
    const withIt = sent(addressesAndBalancesAnswerFor(ask({}), WITH_ADDRESS, NOW));
    /* RED WHEN: payroll takes an answer with no address for a whole one, or this page keeps an address it did not ask for. */
    expect(readAddressesAndBalancesAnswer(without, expecting)).toMatchObject({ ok: false, code: 'not-an-answer' });
    expect(readBalancesAnswer(withIt, expecting)).toMatchObject({ ok: false, code: 'not-an-answer' });
    expect(() => addressesAndBalancesAnswerFor(ask({}), SHOWN, NOW)).toThrow(AddressesAndBalancesRefused);
  });

  it('is held to its own page, its own ask and whole amounts, as the other is', () => {
    const good = addressesAndBalancesAnswerFor(ask(), SHOWN, NOW);
    const read = (over: object) => readBalancesAnswer({ ...good, ...over }, expecting);
    expect(read({ origin: 'https://elsewhere.example' })).toMatchObject({ code: 'origin-mismatch' });
    expect(read({ nonce: 'ab2' })).toMatchObject({ code: 'nonce-mismatch' });
    expect(read({ read: { private: null, public: NOW } })).toMatchObject({ code: 'not-an-answer' });
  });
});
