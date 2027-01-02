/** A company as the wallet is asked for its keys: named by the service, with what opens the keys it changed to since. */
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';

import { kindOf } from './keyring-open-steps.js';
import type { CopiesAsked } from './own-copy-opened.js';
import type { NewerKeysAsked } from './pay-key-copies-asked.js';
import { companyNamedFor, type servedForTheWallet } from './saved-keys-served.js';

/** What opens the keys a company changed to, read for the question that opens the company (`newerKeysIn`). */
export type NewerKeysOf = (accountId: string) => Promise<NewerKeysAsked>;

/** A company whose keys are asked of the wallet, as the service's record names it, with the seat's sealed copies to open. */
export interface CompanyAsked extends CopiesAsked {
  accountId: string;
  label: CompanyLabel;
  account: AccountAddress | null;
  /** The checks of the company's newer keys, for its served copy to be known by. */
  keyChecks?: NewerKeysAsked['keyChecks'];
}

/** The served keys, with the checks of the newer keys added to the entry of the company that was asked about. */
export const servedWithChecks = (
  served: Awaited<ReturnType<typeof servedForTheWallet>>,
  company: CompanyAsked | 'new' | null
): Awaited<ReturnType<typeof servedForTheWallet>> =>
  company === null || company === 'new' || company.keyChecks === undefined
    ? served
    : served.map((s) => (s.accountId === company.accountId ? { ...s, keyChecks: company.keyChecks! } : s));

/** The company the person opened, as the wallet is asked for it with its copies of pay keys; null, with why written, when
 * the service will not name it or it has no account: the saved keys still open. */
export const companyToOpen = async (
  opening: string | undefined,
  newerKeysOf: NewerKeysOf | undefined,
  note: (why: string) => void
): Promise<CompanyAsked | null> => {
  if (opening === undefined) return null;
  const named = await companyNamedFor(opening).catch((e: unknown) => {
    note(`the service did not name the company (${kindOf(e)}), so only the saved keys are opened`);
    return null;
  });
  if (named === null || named.account === null) return null;
  const newer = await newerKeysOf?.(opening).catch((e: unknown) => {
    note(`the changes of the company's key were not read (${kindOf(e)}), so no newer key is asked for`);
    return undefined;
  });
  return { ...named, ...(newer === undefined || newer.keyChecks.length === 0 ? {} : newer) };
};
