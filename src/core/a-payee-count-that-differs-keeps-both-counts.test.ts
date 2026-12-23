/** A proposal whose payee count is not its payments' is refused with both counts kept, in words that fit where it was checked. */
import { ledgerFormOf } from 'vaults-core/core/assets.js';
import {
  PAYEES_NOT_AS_APPROVED,
  refuseWhatTheVaultCannotPay,
  VaultCannotPayThisProposal
} from 'vaults-core/core/vault-holdings.js';
import { TEST_TOKEN_ROW } from 'vaults-core/testing/assets.js';
import { describe, expect, it } from 'vitest';

const shielded = ledgerFormOf(TEST_TOKEN_ROW, 'shielded');
const neverRead = {
  held: () => Promise.reject(new Error('no vault is read once the count differs')),
  fits: () => Promise.reject(new Error('no vault is read once the count differs'))
};

const refusedFor = async (sentAgain?: boolean): Promise<unknown> => {
  if (shielded.of === 'no-such-form') throw new Error('the test token has a private form');
  return refuseWhatTheVaultCannotPay(neverRead, {
    vault: 'c4'.repeat(32),
    asset: TEST_TOKEN_ROW,
    payments: [
      { payee: { kind: 'shielded' }, token: shielded.token, amount: 5n },
      { payee: { kind: 'shielded' }, token: shielded.token, amount: 7n }
    ],
    payees: 3n,
    total: 12n,
    ...(sentAgain === undefined ? {} : { sentAgain })
  }).catch((e: unknown) => e);
};

describe('A PAYEE COUNT THAT IS NOT THE COUNT OF THE PAYMENTS CHECKED', () => {
  it('is refused at a first raise with both counts, in the words of what was checked', async () => {
    const refused = await refusedFor();
    expect(refused).toBeInstanceOf(VaultCannotPayThisProposal);
    /* RED WHEN: the refusal drops the payments handed in or the count raised over. */
    expect(refused).toMatchObject({ why: 'not-the-proposal', held: 2n, asked: 3n });
    /* RED WHEN: a first raise, which nobody approved yet, is told it differs from what the signers approved. */
    expect(refused).toHaveProperty('message', expect.stringContaining('raised over 3 payments and 2 were handed in'));
  });

  it('is refused for a run sent again as not the approved list, both counts kept', async () => {
    const refused = await refusedFor(true);
    /* RED WHEN: a run sent again is not told to raise again from the approved list, or the counts are dropped. */
    expect(refused).toMatchObject({ message: PAYEES_NOT_AS_APPROVED, held: 2n, asked: 3n });
  });
});
