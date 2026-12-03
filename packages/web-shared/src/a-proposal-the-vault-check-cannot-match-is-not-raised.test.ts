/**
 * A proposal whose payments are not what the signers approve is not raised: the one vault check every device raise runs
 * refuses a mismatched count, total, empty payment, token or mixed form before the vault is asked.
 */
import { describe, expect, it } from 'vitest';

import { type LedgerForm, ledgerFormOf } from '../../../src/core/assets.js';
import {
  type PaymentAsked,
  refuseWhatTheVaultCannotPay,
  type VaultCannotPayThisProposal,
  type VaultHoldings
} from '../../../src/core/vault-holdings.js';
import { TEST_TOKEN_ROW } from '../../../src/testing/assets.js';

const VAULT = 'c4'.repeat(32);
const tokenIn = (form: LedgerForm): string => {
  const answer = ledgerFormOf(TEST_TOKEN_ROW, form);
  if (answer.of === 'no-such-form') throw new Error('the test token has both forms');
  return answer.token;
};
const paying = (form: LedgerForm, amount: bigint): PaymentAsked => ({
  payee: { kind: form },
  token: tokenIn(form),
  amount
});

const asked: string[] = [];
const plenty: VaultHoldings = {
  held: async (_vault, form) => {
    asked.push(form);
    return { of: 'held', amount: 10n ** 12n };
  },
  fits: async () => ({ of: 'fits' })
};
const checked = (payments: PaymentAsked[], over: { payees?: bigint; total?: bigint } = {}) => {
  asked.length = 0;
  return refuseWhatTheVaultCannotPay(
    plenty,
    {
      vault: VAULT,
      asset: TEST_TOKEN_ROW,
      payments,
      payees: over.payees ?? BigInt(payments.length),
      total: over.total ?? payments.reduce((a, p) => a + p.amount, 0n)
    },
    ['shielded', 'unshielded']
  ).then(
    () => 'raised',
    (e: VaultCannotPayThisProposal) => e.why
  );
};

describe('THE VAULT CHECK EVERY RAISE ON A DEVICE RUNS', () => {
  it('refuses payments that are not the proposal, before the vault is asked', async () => {
    const two = [paying('shielded', 100n), paying('shielded', 200n)];
    /* RED WHEN: a proposal is raised over a count of payments other than the people it pays. */
    expect(await checked(two, { payees: 3n })).toBe('not-the-proposal');
    /* RED WHEN: a proposal is raised whose payments add up to another total than the signers approve. */
    expect(await checked(two, { total: 299n })).toBe('not-the-proposal');
    /* RED WHEN: a proposal is raised with a payment of nothing. */
    expect(await checked([paying('shielded', 0n)])).toBe('not-the-proposal');
    /* RED WHEN: a proposal is raised that pays private and public money in one proposal. */
    expect(await checked([paying('shielded', 100n), paying('unshielded', 100n)])).toBe('not-the-proposal');
    /* RED WHEN: a proposal is raised naming a token that is not the money it pays. */
    expect(await checked([{ ...paying('shielded', 100n), token: 'ab'.repeat(32) }])).toBe('misnamed');
    expect(await checked([])).toBe('not-the-proposal');
    expect(asked).toEqual([]);
  });

  it('asks the vault for a proposal that matches, in its form, and raises it when the vault holds it', async () => {
    expect(await checked([paying('unshielded', 100n), paying('unshielded', 50n)])).toBe('raised');
    expect(asked).toEqual(['unshielded']);
  });
});
