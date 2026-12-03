/**
 * Which company a person may ask their wallet to open, from their own memberships and never from what the page claims.
 * Warning: the company is the one value a wallet cannot observe, so membership is checked here as well as at the route.
 */
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import { readAccountAddress, readCompanyLabel } from 'midnight-identity/profile/company-label';

import type { PostgresStore } from '../db/postgres-store.js';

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
 * The company the signed-in person may open: its label, which makes it unlockable, and its account when a chain assigned one.
 * @throws NoCompanyAddress when the signed-in person is not a member or the company has no label.
 */
export async function companyForSession(
  store: Pick<PostgresStore, 'getAccount'>,
  userId: string,
  accountId: string
): Promise<CompanyNamed> {
  const rec = await store.getAccount(accountId);
  // One answer for missing and not-yours, or a caller could enumerate account ids by the difference.
  if (!rec || !rec.memberUserIds.includes(userId)) {
    throw new NoCompanyAddress('company-not-yours', 'account not found');
  }
  const label = readCompanyLabel(rec.companyLabel);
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

/**
 * The same company for an invitee, carried in the sealed offer only the link holder can open; null for a company with no label, so an invitation can still be raised.
 */
export async function companyForOffer(
  store: Pick<PostgresStore, 'getAccount'>,
  accountId: string
): Promise<CompanyNamed | null> {
  const rec = await store.getAccount(accountId);
  if (!rec) return null;
  const label = readCompanyLabel(rec.companyLabel);
  if (label === null) return null;
  return { label, account: chainAccountOf(rec) };
}
