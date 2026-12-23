/**
 * A signer's vault keys folded into the roster as the device that files them would, checked as the fold checks them,
 * for the tests that drive a vault rather than the fold (`vault-keys-are-offered-and-folded.test.ts` drives that).
 */
import { type CompanyLabel, readAccountAddress, readCompanyLabel } from 'midnight-identity/profile/company-label';
import { openAccount, sealAccount } from 'vaults-core/core/account.js';
import type { Hex } from 'vaults-core/core/crypto.js';
import { rosterWithVaultKeys, type SignedVaultKeys, vaultKeyIndexOf } from 'vaults-core/core/vault-keys.js';

import { partVersionsOf, type PostgresStore, versionOf } from '../../src/db/postgres-store.js';
import type { CompanyWriteScopeOf } from '../../src/db/scopes.js';

/** Folds the keys into the account and its vault key index in one company transaction, each on the version it read. */
export const keysFoldedIntoTheRoster = async (
  store: Pick<PostgresStore, 'at'>,
  scope: CompanyWriteScopeOf,
  viewingKey: string,
  label: CompanyLabel | string,
  account: string,
  signerId: string,
  keys: SignedVaultKeys
): Promise<void> => {
  const companyLabel = readCompanyLabel(label);
  const accountAddress = readAccountAddress(account);
  if (companyLabel === null || accountAddress === null)
    throw new Error('keys are folded only for a company label and an account address');
  const accountId = scope.company;
  await store.at(scope).write(async (ops) => {
    const rec = await ops.getAccount();
    if (rec === null) throw new Error(`no account ${accountId} is kept, so no keys were folded into it`);
    const next = rosterWithVaultKeys(
      openAccount(rec, viewingKey as Hex),
      accountId,
      companyLabel,
      accountAddress,
      signerId,
      keys
    );
    if (next === 'already-given') return;
    await ops.writeEveryPart(
      sealAccount(next, viewingKey as Hex, rec.pendingSigners, rec.keyEpoch),
      partVersionsOf(rec)
    );
    const index = await ops.getVaultKeyIndex();
    await ops.putVaultKeyIndex(vaultKeyIndexOf(next), index === null ? 0 : versionOf(index));
  });
};
