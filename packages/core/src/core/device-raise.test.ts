import { describe, expect, it } from 'vitest';

import { type PaymentChecked, paymentsCheckedDigest, WRITTEN_DOWN_IS_NOT_WHAT_IS_CHECKED } from './device-raise.js';
import { redactSecrets } from './redact-secrets.js';

/** The digest tells apart every change a run could make to its payments, and reads one amount written two ways as one. */
const A = 'ab'.repeat(32);
const Z = '0'.repeat(64);
const TWO: PaymentChecked[] = [
  { kind: 'shielded', token: A, amount: '100' },
  { kind: 'unshielded', token: Z, amount: 5n }
];

describe('THE DIGEST OF THE PAYMENTS CHECKED', () => {
  it('is the sha-256 of a fixed domain and the rows, derived independently of this module', () => {
    /* Computed outside this code, with python3's hashlib over the domain and the rows as compact JSON.
     * RED WHEN: the domain, the field order, the separator or the hash changes. */
    expect(paymentsCheckedDigest(TWO)).toBe('9eeae1ead1cc13449294e1e231e19c7f78ce3117dc646eb84fca08584d44da27');
    expect(paymentsCheckedDigest(TWO)).toMatch(/^[0-9a-f]{64}$/u);
  });

  it('changes with every field of every payment, with the order and with the count', () => {
    const base = paymentsCheckedDigest(TWO);
    for (const [why, other] of [
      ['a kind', [{ kind: 'unshielded', token: A, amount: '100' }, TWO[1]!]],
      ['a token', [{ kind: 'shielded', token: 'cd'.repeat(32), amount: '100' }, TWO[1]!]],
      ['an amount', [{ kind: 'shielded', token: A, amount: '101' }, TWO[1]!]],
      ['the order', [TWO[1]!, TWO[0]!]],
      ['one fewer', [TWO[0]!]],
      ['one more', [...TWO, TWO[1]!]],
      ['none', []]
    ] as const) {
      /* RED WHEN: a field, the order or the count is left out of the digest - that change then goes through unnoticed. */
      expect(paymentsCheckedDigest(other as readonly PaymentChecked[]), why).not.toBe(base);
    }
  });

  it('reads one amount written as a string or a bigint, with or without leading zeroes, and one token in either case, as the same', () => {
    const base = paymentsCheckedDigest(TWO);
    /* RED WHEN: a string and a bigint of one amount digest apart - the page sends strings and the service holds bigints. */
    expect(
      paymentsCheckedDigest([
        { kind: 'shielded', token: A, amount: 100n },
        { kind: 'unshielded', token: Z, amount: '5' }
      ])
    ).toBe(base);
    expect(
      paymentsCheckedDigest([
        { kind: 'shielded', token: A.toUpperCase(), amount: '0100' },
        { kind: 'unshielded', token: Z, amount: '005' }
      ])
    ).toBe(base);
  });

  it('refuses an amount that is not a whole number rather than digesting it', () => {
    for (const amount of ['1e4', '-5', '1.5', '', ' 5', -5n]) {
      /* RED WHEN: a malformed amount is digested - two different readings of it could then agree. */
      expect(() => paymentsCheckedDigest([{ kind: 'shielded', token: A, amount }]), String(amount)).toThrow(
        /not a whole number/u
      );
    }
  });
});

describe('EVERY REFUSAL HERE REACHES THE REFUSAL LOG AS WRITTEN', () => {
  it('none is taken for a recovery phrase and hidden', () => {
    for (const sentence of [WRITTEN_DOWN_IS_NOT_WHAT_IS_CHECKED]) {
      /* RED WHEN: a sentence runs twelve short words together - the log then shows a redaction where the reason should be. */
      expect(redactSecrets(sentence), sentence).toBe(sentence);
    }
  });
});
