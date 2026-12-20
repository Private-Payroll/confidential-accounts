/** The page's reads of the chain before any view of a company is open, each asked of the person's own wallet. */
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';

import { holdersFromTheWallet } from './wallet-asks.js';
import type { Openable } from './wallet-sign-in.js';

/** Where a company is on the chain: its label and its account. */
interface OnTheChain {
  readonly company: CompanyLabel;
  readonly account: AccountAddress;
}

/** Settles once the wallet reads who holds the company's account; throws as the wallet's read throws when it reads nothing. */
export const accountReadByTheWallet = async (
  walletOrigin: string,
  where: OnTheChain,
  view?: Openable,
  atOrigin?: string
): Promise<void> => {
  await holdersFromTheWallet(walletOrigin, where, view, atOrigin);
};

/** True when the person's wallet, reading the account itself, shows the founding seat's sealing key and its wrap on it. */
export async function walletShowsFoundingSealed(
  walletOrigin: string,
  company: CompanyLabel,
  account: AccountAddress,
  view?: Openable,
  atOrigin?: string
): Promise<boolean> {
  const read = await holdersFromTheWallet(walletOrigin, { company, account, foundingSealed: true }, view, atOrigin);
  return read.foundingSealed === true;
}

/** The indexer the wallet reads the company's chain through, or null when it names none. */
export const indexerNamedByTheWallet = async (walletOrigin: string, where: OnTheChain) =>
  (await holdersFromTheWallet(walletOrigin, where)).indexer;
