/** What a company's page asks a wallet for, where money is about to come. */
import { PROGRESS_SCHEMA } from 'midnight-identity/profile/channel';
import type { AccountAddress, CompanyLabel, VaultAddress } from 'midnight-identity/profile/company-label';
import { readAccountAddress, readCompanyLabel, readVaultAddress } from 'midnight-identity/profile/company-label';

const read = <T>(value: T | null): T => {
  if (value === null) throw new Error('these tests name something that is not one');
  return value;
};

export const companyNamed: {
  readonly label: CompanyLabel;
  readonly account: AccountAddress;
  readonly vault: VaultAddress;
} = {
  label: read(readCompanyLabel(`co_${'1a'.repeat(32)}`)),
  account: read(readAccountAddress('2b'.repeat(32))),
  vault: read(readVaultAddress('3c'.repeat(32)))
};

let asked = 0;
const act = (intent: Readonly<Record<string, string>>): object => ({
  schema: 'midnight-identity/disclosure-request/v1',
  kind: 'act',
  requester: { name: 'Payroll', rdns: 'example.payroll' },
  purpose: 'Asked by a test.',
  nonce: `asked-${String((asked += 1))}`,
  expiresAt: Date.now() + 20 * 60_000,
  progress: PROGRESS_SCHEMA,
  intent: {
    record: 'acc_1',
    company: companyNamed.label,
    account: companyNamed.account,
    token: '4d'.repeat(32),
    ...intent
  }
});

/** Somebody invited to be paid, accepting it. */
export const payeeJoins = (): object => act({ name: 'join-by-code' });

/** The same by the address that was invited. */
export const payeeClaims = (): object => act({ name: 'claim-by-address', address: 'mn_addr_preprod1invited' });

/** A signer putting private money into a vault. */
export const depositInto = (): object =>
  act({ name: 'private-deposit', vault: companyNamed.vault, called: 'Main', amount: '100' });

/** The same with public money. */
export const publicDepositInto = (): object =>
  act({ name: 'public-deposit', vault: companyNamed.vault, called: 'Main', amount: '100' });
