/** A proposal is not raised over a vault the chain cannot be read for, and the refusal carries the read's own reason. */
import { ledgerFormOf } from 'vaults-core/core/assets.js';
import { refuseWhatTheVaultCannotPay, VaultCannotPayThisProposal } from 'vaults-core/core/vault-holdings.js';
import { TEST_TOKEN_ROW } from 'vaults-core/testing/assets.js';
import { describe, expect, it } from 'vitest';

const shielded = ledgerFormOf(TEST_TOKEN_ROW, 'shielded');

describe('A VAULT THE CHAIN CANNOT BE READ FOR', () => {
  it('refuses the proposal as unreadable, saying why the read failed', async () => {
    if (shielded.of === 'no-such-form') throw new Error('the test token has a private form');
    const refused = await refuseWhatTheVaultCannotPay(
      {
        held: async () => ({ of: 'unreadable', why: 'the indexer did not answer' }),
        fits: async () => ({ of: 'fits' })
      },
      {
        vault: 'c4'.repeat(32),
        asset: TEST_TOKEN_ROW,
        payments: [{ payee: { kind: 'shielded' }, token: shielded.token, amount: 5n }],
        payees: 1n,
        total: 5n
      },
      ['shielded']
    ).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(VaultCannotPayThisProposal);
    expect(refused).toHaveProperty('why', 'unreadable');
    /* RED WHEN: the refusal drops the reason the read gave. */
    expect(refused).toHaveProperty('message', expect.stringContaining('(the indexer did not answer)'));
  });
});
