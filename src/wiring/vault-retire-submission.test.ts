/**
 * **WHAT THE COMPANY'S FEE PAYER PAYS FOR WHEN A VAULT IS RETIRED**: the vault's own `retire` and the company's
 * account's `vaultGovernance` it asks, in one transaction that moves no coin.
 */
import { aCoinToAPerson, callsIn } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { refusalForRetire } from 'vaults-core/wiring/vault-retire-submission.js';
import { describe, expect, it } from 'vitest';

const ACCOUNT = 'c0'.repeat(32);
const VAULT = 'ab'.repeat(32);
const OTHER = 'ee'.repeat(32);
const both = [
  [VAULT, 'retire'],
  [ACCOUNT, 'vaultGovernance']
] as const;
const refuse = /Nothing was sent\./u;

describe("A VAULT'S RETIRE, AS THE FEE PAYER READS IT", () => {
  it("pays for this vault's retire asking this company's account to retire it, and nothing else", () => {
    expect(refusalForRetire(callsIn(both), { vault: VAULT, account: ACCOUNT })).toBeNull();
    /* RED WHEN: a retire of another vault, or one asking another account, is paid for under this vault's route. */
    expect(refusalForRetire(callsIn(both), { vault: OTHER, account: ACCOUNT })).toMatch(refuse);
    expect(refusalForRetire(callsIn(both), { vault: VAULT, account: OTHER })).toMatch(refuse);
    /* RED WHEN: the account's retire is paid for without the vault's own, which is what refuses a vault still holding money. */
    expect(refusalForRetire(callsIn([[ACCOUNT, 'vaultGovernance']]), { vault: VAULT, account: ACCOUNT })).toMatch(
      refuse
    );
    /* RED WHEN: another call rides beside the retire. */
    expect(refusalForRetire(callsIn([...both, [VAULT, 'payout']]), { vault: VAULT, account: ACCOUNT })).toMatch(refuse);
    /* RED WHEN: a retire that moves coins is paid for, or refused in words about another call. */
    expect(
      refusalForRetire(callsIn(both, { guaranteedOffer: aCoinToAPerson() }), { vault: VAULT, account: ACCOUNT })
    ).toMatch(/this vault being retired moves none/u);
  });
});
