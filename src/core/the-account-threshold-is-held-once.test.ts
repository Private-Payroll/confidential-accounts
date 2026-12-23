/** The account's threshold is held once, by the chain: the service keeps no copy of it, sealed or readable. */
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { openAccount, sealAccount } from 'vaults-core/core/account.js';
import { SimulatedCommitments, SimulatedLedger } from 'vaults-core/core/ledger.js';
import { sealRecord } from 'vaults-core/core/sealed-records.js';
import { describe, expect, it } from 'vitest';

import { freshStore } from '../testing/fresh-store.js';
import { AccountService } from './account-service.js';

const THREE = [
  { name: 'Ada', role: 'admin' as const },
  { name: 'Blake', role: 'approver' as const },
  { name: 'Cleo', role: 'approver' as const }
];

async function harness() {
  const store = await freshStore();
  const ledger = new SimulatedLedger(SimulatedCommitments);
  return { store, ledger, accounts: new AccountService(store, ledger, SimulatedCommitments) };
}

describe('the service keeps no copy of the account threshold', () => {
  it('drops a threshold an older record carries, on read and on the next write', async () => {
    /* RED WHEN: openAccount takes the threshold of a stored policy back into the opened account. */
    const h = await harness();
    const c = await h.accounts.create('Northwind Ltd', THREE, 2, undefined, drawCompanyLabel());
    const rec = await h.accounts.require(c.scope);
    const old = {
      ...rec,
      sealedPolicy: sealRecord(
        'policy',
        rec.id,
        { policy: { threshold: 2, limitsByRole: {} }, recovery: { signerIds: [], threshold: 1 } },
        c.viewingKey
      )
    };
    const opened = openAccount(old, c.viewingKey);
    expect(Object.keys(opened.policy)).toEqual(['limitsByRole']);
    expect(Object.keys(sealAccount(opened, c.viewingKey, [], 0))).not.toContain('threshold');
  });

  it("has no removal of its own: a removal is the devices'", () => {
    /* RED WHEN: AccountService.removeSigner comes back. */
    expect('removeSigner' in AccountService.prototype).toBe(false);
  });
});
