import { describe, expect, it } from 'vitest';

import { ACT_INTENTS } from './act-intents.js';
import { type KeyringRequest, parseAsk, readFoundingAsked, REQUEST_SCHEMA } from './request.js';

/*
 * WHAT A COMPANY'S CREATION CARRIES OVER THE WIRE, READ WHOLE: what a page asks a new company to be founded with,
 * beside the saved keys the wallet writes its seat into; and what finishing one is asked for by.
 */
const PAGE = 'https://app.payroll.example';
const keyring = (over: Record<string, unknown> = {}) => ({
  schema: REQUEST_SCHEMA,
  kind: 'keyring',
  requester: { name: 'Payroll', rdns: 'example.payroll' },
  purpose: 'x',
  nonce: 'k1',
  expiresAt: Date.now() + 600_000,
  person: 'usr_a',
  ...over
});
const keyringAsk = (over: Record<string, unknown>): KeyringRequest => {
  const parsed = parseAsk(keyring(over), PAGE, Date.now());
  if (parsed.kind !== 'keyring') throw new Error('the ask is not a keyring ask');
  return parsed;
};
const FOUNDING = { name: 'Acme Ltd', signer: { name: 'Priya', role: 'admin' } };
const SAVED = { sealed: null, version: 0 };

describe('A FOUNDING IS ASKED FOR WITH ITS NAMES ONLY WITH STARTING A COMPANY, AND THE SAVED KEYS WITH ANY KEYRING ASK', () => {
  /* RED WHEN: the company's names or the saved keys a page hands in are lost, or changed, on the way to the wallet. */
  it('reads the founding and the saved keys of an ask that starts a company', () => {
    const ask = keyringAsk({ drawLabel: true, founding: FOUNDING, keyring: SAVED });
    expect(ask.founding).toEqual(FOUNDING);
    expect(ask.keyring).toEqual(SAVED);
  });

  /* RED WHEN: a founding rides on an ask that starts no company, so the wallet could sign a founding nobody asked it to start. */
  it('refuses a founding on an ask that starts no company, and takes the saved keys on any keyring ask', () => {
    expect(() => parseAsk(keyring({ founding: FOUNDING }), PAGE, Date.now())).toThrow(
      /does not ask your wallet to start one/u
    );
    /* RED WHEN: an ask for a company that exists may not hand the saved keys in, so the page must open them. */
    expect(keyringAsk({ keyring: SAVED }).keyring).toEqual(SAVED);
  });

  /* RED WHEN: a name the wallet would sign into a roster is empty or unbounded, a role is not one of the four, or anything else rides along. */
  it('reads a founding only as two names of 1 to 200 characters and one of the four roles', () => {
    expect(readFoundingAsked(FOUNDING)).toEqual(FOUNDING);
    for (const bad of [
      { ...FOUNDING, name: ' ' },
      { ...FOUNDING, name: 'x'.repeat(201) },
      { ...FOUNDING, signer: { name: 'Priya', role: 'owner' } },
      { ...FOUNDING, extra: 1 },
      { ...FOUNDING, signer: { ...FOUNDING.signer, extra: 1 } },
      null,
      'Acme'
    ])
      expect(readFoundingAsked(bad)).toBeNull();
    expect(() =>
      parseAsk(keyring({ drawLabel: true, founding: { name: '' }, keyring: SAVED }), PAGE, Date.now())
    ).toThrow(/in a form this wallet does not read/u);
  });
});

describe('FINISHING A COMPANY IS ASKED FOR BY ITS LABEL ALONE', () => {
  it("finishing a company takes the company's label alone, and asks the service only to record its creation and pay its fees", () => {
    /* RED WHEN: finishing a company may ask the service for anything but its creation's record and the fee of what the wallet sends. */
    expect(ACT_INTENTS['finish-company']).toEqual({
      fields: { company: 'company' },
      calls: [
        { method: 'POST', path: '/api/accounts/:record/creation' },
        { method: 'POST', path: '/api/accounts/:record/fee' }
      ]
    });
  });
});
