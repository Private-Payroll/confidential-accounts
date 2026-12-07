/**
 * Which company a person may ask their wallet to open, from their own memberships and never from what the page claims.
 * Warning: the company is the one value a wallet cannot observe, so it is read only under the scope a member's check made.
 */
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import { readAccountAddress, readCompanyLabel } from 'midnight-identity/profile/company-label';

import type { PostgresStore } from '../db/postgres-store.js';
import type { CompanyWriteScopeOf } from '../db/scopes.js';

// The one way past the address-provenance refusal is the process's environment, which a request cannot reach; read per call, and always false in a browser.
const inDevelopment = (): boolean =>
  (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
    ?.ALLOW_SIMULATED_COMPANY_ADDRESS === '1';

export type CompanyFailure =
  /** Not a member, or no such account: the same answer for both. */
  | 'company-not-yours'
  /** A real company of yours created without a label, so no wallet can derive its keys. */
  | 'company-has-no-label'
  /** A real company of yours that has no contract, so it has no address. */
  | 'company-not-on-a-chain'
  /** A real company of yours whose address no chain assigned: something made up, the only case a developer may work past. */
  | 'company-address-not-from-a-chain';

export class NoCompanyAddress extends Error {
  readonly code: CompanyFailure;
  constructor(code: CompanyFailure, message: string) {
    super(message);
    this.name = 'NoCompanyAddress';
    this.code = code;
  }
}

/** A label is stored for the company and is not a company label: a fault of the record, never a company without one. */
export class StoredLabelUnreadable extends Error {
  constructor() {
    super(
      "this company's stored label is not a company label, so nothing that needs it can be read. Nothing was changed; " +
        'contact support.'
    );
    this.name = 'StoredLabelUnreadable';
  }
}

/**
 * The label a company's record stores, or null when it stores none.
 * @throws StoredLabelUnreadable when a label is stored and is not a company label.
 */
export const storedLabelOf = (stored: string | null | undefined): CompanyLabel | null => {
  if (stored === null || stored === undefined) return null;
  const label = readCompanyLabel(stored);
  if (label === null) throw new StoredLabelUnreadable();
  return label;
};

/** A company as a wallet is asked about it: the label its keys derive from, and the account carrying it when a chain assigned one, else null. */
export interface CompanyNamed {
  readonly label: CompanyLabel;
  readonly account: AccountAddress | null;
}

/** The account's address, when a chain assigned it (or, in development, when it was simulated), else null. */
const chainAccountOf = (rec: {
  contractAddress?: string | null;
  addressSource?: string | null;
}): AccountAddress | null => {
  const account = readAccountAddress(rec.contractAddress);
  if (account === null) return null;
  return rec.addressSource === 'chain' || inDevelopment() ? account : null;
};

/**
 * The company a member may open: its label, which makes it unlockable, and its account when a chain assigned one.
 * @param scope the scope the company check made for a member of the company.
 * @throws NoCompanyAddress when the company keeps no account or has no label.
 * @throws StoredLabelUnreadable when its stored label is not a company label.
 */
export async function companyForSession(
  store: Pick<PostgresStore, 'at'>,
  scope: CompanyWriteScopeOf
): Promise<CompanyNamed> {
  const rec = await store.at(scope).read((r) => r.getAccount());
  // The same answer the company check gives a person who is not a member, so the two cannot be told apart.
  if (!rec) throw new NoCompanyAddress('company-not-yours', 'account not found');
  const label = storedLabelOf(rec.companyLabel);
  if (label === null) {
    // No label, so no: substituting anything else would be this service choosing which keys a wallet derives.
    throw new NoCompanyAddress(
      'company-has-no-label',
      'this company was created without a label, so there is nothing a wallet can derive its keys from. ' +
        "Companies are created with the label the founding signer's wallet makes up; this one cannot be " +
        'opened with a wallet.'
    );
  }
  return { label, account: chainAccountOf(rec) };
}

/** The company a label names, as a payee's wallet asks for it; null when no company carries that label. */
export async function companyUnderLabel(
  store: Pick<PostgresStore, 'accountUnderLabel'>,
  asked: string
): Promise<CompanyNamed | null> {
  const label = readCompanyLabel(asked);
  const rec = label === null ? null : await store.accountUnderLabel(label);
  return label === null || rec === null ? null : { label, account: chainAccountOf(rec) };
}
