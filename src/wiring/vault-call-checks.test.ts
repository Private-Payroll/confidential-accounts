/** **EACH KIND OF VAULT CALL THE COMPANY'S FEE PAYER ADDS A FEE TO, AND THE CHECK ITS TRANSACTION MUST PASS.** */
import { callsIn } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { isVaultCallKind, movesNothing, vaultCallRefusal } from 'vaults-core/wiring/vault-call-checks.js';
import { describe, expect, it } from 'vitest';

const ACCOUNT = 'c0'.repeat(32);
const VAULT = 'ab'.repeat(32);
const retire = [
  [VAULT, 'retire'],
  [ACCOUNT, 'vaultGovernance']
] as const;

describe('WHAT THE FEE PAYER TAKES EACH KIND OF VAULT CALL TO MOVE', () => {
  it("pays for a vault's retire and its start as calls moving nothing, and never as ones moving the vault's coins", () => {
    /* RED WHEN: a call that moves none of the vault's coins is taken as a payment of them, or a payment as moving nothing. */
    expect((['vault-retire', 'vault-secret', 'vault-copy'] as const).map(movesNothing)).toEqual([true, true, true]);
    expect((['payout', 'merge', 'public-payout'] as const).map(movesNothing)).toEqual([false, false, false]);
  });
});

describe('ONE TABLE OF VAULT CALL KINDS, READ BY THE SERVICE AND BY THE WALLET THAT SENDS STRAIGHT TO THE CHAIN', () => {
  it("a kind whose check reads the company's account is refused when no account is named, and one that reads none is checked without it", () => {
    /* RED WHEN: a call checked against the company's account is let through, or checked against nothing, when the sender names no account. */
    expect(vaultCallRefusal('vault-retire', callsIn(retire), { vault: VAULT, account: undefined })).toBe(
      'it names no account for the vault it calls'
    );
    expect(vaultCallRefusal('vault-retire', callsIn(retire), { vault: VAULT, account: ACCOUNT })).toBeNull();
    expect(
      vaultCallRefusal('vault-copy', callsIn([[VAULT, 'writeSecretCopy']]), { vault: VAULT, account: undefined })
    ).toBeNull();
  });

  it('names exactly the six vault call kinds, and no other', () => {
    /* RED WHEN: a kind the table does not hold is taken as a vault call, so it reaches no check at all. */
    expect(
      ['vault-secret', 'vault-copy', 'vault-retire', 'payout', 'merge', 'public-payout'].every(isVaultCallKind)
    ).toBe(true);
    expect(['account-call', 'deposit', 'vault-forget', 'toString'].some(isVaultCallKind)).toBe(false);
  });
});
