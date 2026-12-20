/* Where this wallet reads the chain around a company's view, so there is one named file for it; nothing here reaches
 * the company's service. */
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import type { AccountHoldersRead } from 'midnight-identity/profile/records-key';

import type { OwnChainReads, RolesRead } from '../../../../packages/web-shared/src/company-view-doors.js';
import type { CompanyChain } from '../actions/company-reach.js';
import { StepRefused } from '../actions/definition.js';

export { accountAtOneBlockOver, accountPresenceAt } from '../../../../packages/web-shared/src/vault-on-chain-here.js';
export { liveCompanyChain } from './company-chain.js';
export {
  accountFieldsIn,
  contractsOnChain,
  deployFromIndexerAt,
  fromIndexerAt,
  type HoldersOnChain,
  holdersOnChain,
  type LabelOnAccount,
  labelOnAccount,
  labelReader,
  seatsInAccountState,
  type VaultOnChain,
  vaultOnChain
} from './company-label-on-chain.js';
/** The anchors the company's account holds on the chain, read through this wallet's builder and indexer. */
export { anchorsOnChainAt as companyAnchorsOnChain } from '../../../../packages/web-shared/src/records-anchored-here.js';

/** Thrown when this wallet's own indexer does not answer with the company's account at one block. */
export class AccountNotReadAtOneBlock extends Error {
  constructor() {
    super("this wallet could not read the company's account at one block, so nothing was built or sent.");
    this.name = 'AccountNotReadAtOneBlock';
  }
}

/**
 * What this wallet reads of the company on the chain for its view, through its own indexer; every other door of the
 * view is refused rather than asked of the page.
 */
export const ownChainReadsOf = (chain: Pick<CompanyChain, 'callState'>, account: AccountAddress): OwnChainReads => {
  const notHere = (what: string) => async (): Promise<never> => {
    throw new Error(`this wallet reads ${what} on the chain itself, never through the page, and nothing was read.`);
  };
  return Object.freeze<OwnChainReads>({
    callState: async () => {
      const read = await chain.callState(account);
      if (read === null) throw new AccountNotReadAtOneBlock();
      return { ...read, account };
    },
    vaultChain: notHere('a vault'),
    payoutState: notHere("a vault's payouts"),
    authority: notHere("who holds the company's account"),
    committeeChange: notHere('a change of the committee')
  });
};

/** Who holds the company, read by this wallet off the chain; a refusal the wallet words is the step's. */
export const holdersOn =
  (chain: CompanyChain, account: AccountAddress, label: CompanyLabel) => async (): Promise<AccountHoldersRead> => {
    const now = await chain.holders(account, label);
    if ('key' in now) throw new StepRefused(now);
    return now;
  };

/** What the company's account holds under the keys asked, read by this wallet off the chain; a refusal the wallet words is the step's. */
export const rolesOn =
  (chain: Pick<CompanyChain, 'roles'>, account: AccountAddress, label: CompanyLabel) =>
  async (asked: readonly string[]): Promise<RolesRead> => {
    if (chain.roles === undefined) throw new Error("this wallet cannot read the company account's entries.");
    const read = await chain.roles(account, label, asked);
    if ('key' in read) throw new StepRefused(read);
    return { roles: read };
  };
