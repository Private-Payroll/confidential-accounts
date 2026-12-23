/** A company's signers are held once: on its account record until a seat files the roster record, and only in that record after. */
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { openAccount } from 'vaults-core/core/account.js';
import type { Hex } from 'vaults-core/core/crypto.js';
import { SimulatedLedger } from 'vaults-core/core/ledger.js';
import { ROSTER_ID, sealRoster } from 'vaults-core/core/roster-record.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { signCompanyFiling } from 'vaults-core/midnight/sealed-record-wire.js';
import { VaultPoolVersionAlreadyFiled } from 'vaults-core/midnight/vault-pool.js';
import { describe, expect, it } from 'vitest';

import { freshStore } from '../testing/fresh-store.js';
import { AccountService } from './account-service.js';

const aCompany = async () => {
  const store = await freshStore();
  const accounts = new AccountService(store, new SimulatedLedger(MidnightCommitments), MidnightCommitments);
  const created = await accounts.create(
    'Rostered',
    [
      { name: 'Ada', role: 'admin', userId: 'usr_ada' },
      { name: 'Bo', role: 'approver', userId: 'usr_bo' }
    ],
    1,
    undefined,
    drawCompanyLabel()
  );
  const company = created.account.id;
  const at = store.at(created.scope);
  const key = created.viewingKey as Hex;
  const ada = created.secrets[0]!.signingSecret as Hex;
  /** The roster as a seat's device files it: Bo renamed, so a reader that opens the account record instead is told apart. */
  const version = async (n: number, id = ROSTER_ID) => {
    const now = openAccount((await at.read((r) => r.getAccount()))!, key, await at.read((r) => r.newestRoster()));
    const rec = sealRoster(
      company,
      { name: now.name, signers: now.signers.map((s) => (s.name === 'Bo' ? { ...s, name: 'Bo Two' } : s)) },
      n,
      0,
      key
    );
    return signCompanyFiling({ ...rec, id }, ada);
  };
  const file = (rec: Awaited<ReturnType<typeof version>>) => at.write((ops) => ops.putCompanyRecord(rec));
  return { store, at, accounts, company, key, version, file };
};

describe('THE SIGNER ROSTER IS ONE SIGNED RECORD', () => {
  it('ONLY THE NEXT VERSION IS FILED, AND A RECORD UNDER ANOTHER ID IS NEVER THE ROSTER', async () => {
    const c = await aCompany();
    await expect(c.file(await c.version(1))).resolves.toBeUndefined();
    /* RED WHEN: a version already filed, or one beyond the next, replaces the roster. */
    await expect(c.file(await c.version(1))).rejects.toThrow(VaultPoolVersionAlreadyFiled);
    await expect(c.file(await c.version(3))).rejects.toThrow(/cannot be filed/);
    /* RED WHEN: a record under another id, newer than the roster, is read as the company's roster. */
    await c.file(await c.version(1, 'others'));
    await c.file(await c.version(2, 'others'));
    expect(await c.at.read((r) => r.newestRoster())).toMatchObject({ id: ROSTER_ID, version: 1 });
    expect((await c.at.read((r) => r.rosterVersions())).map((r) => r.version)).toEqual([1]);
    await expect(c.file(await c.version(2))).resolves.toBeUndefined();
  });
});
