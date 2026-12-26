import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';

import { readVaultName } from './company-vaults-read.js';
import { namedIn, type PageView } from './filing-judge.js';
import { keyringFor } from './keyring-person.js';
import { ACT_REFUSAL, type ActRefusal } from './refusals.js';
import { ACCOUNT_ORIGIN } from './session.js';

/** The company as an action in the person's wallet is asked to name it. */
interface NamedForTheWallet {
  readonly record: string;
  readonly company: CompanyLabel;
  readonly account: AccountAddress;
  /** What the company's records call the vault asked about, for the wallet's window to show. */
  readonly called?: string;
}

/** What is checked before the wallet is asked to act on the company `view` reads: its record, label and account, with
 * the name of the `vault` the act is for, or the refusal that stops the press before the wallet is asked. */
export async function namedBefore(
  personId: string,
  view: PageView,
  vault?: string
): Promise<NamedForTheWallet | ActRefusal> {
  if (ACCOUNT_ORIGIN === '') return ACT_REFUSAL.notSetUp;
  if (!(await keyringFor(personId))) return ACT_REFUSAL.notSignedIn;
  const [named, called] = await Promise.all([
    namedIn(view),
    vault === undefined || vault === '' ? null : readVaultName(personId, view, vault)
  ]);
  return named === null
    ? ACT_REFUSAL.didNotFinish
    : {
        record: named.record,
        company: named.company,
        account: named.account,
        ...(called === null ? {} : { called })
      };
}
