/** The code a reader gives a signer, made in the reader's own wallet, which shows its fingerprint to read out. This page is handed
 * the code and never a key. */
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import { writeJoinCode } from 'midnight-identity/profile/join-code';
import { US_TO_A_WALLET } from 'vaults-core/core/wallet-sign-in-ask.js';
import { walletInThisPage } from 'vaults-web-shared/wallet-frame.js';
import { askWalletForAJoinCode } from 'vaults-web-shared/wallet-join-code.js';
import { openWalletDialog } from 'vaults-web-shared/wallet-sign-in.js';

import { keyringFor } from './keyring-person.js';
import { ACT_REFUSAL, ACTED, type ActRefusal, refusalOf } from './refusals.js';
import { ACCOUNT_ORIGIN } from './session.js';

/** What a reader's join code is for, in the wallet's words, sent and never shown. */
const READER_PARTS = { kind: 'reader' } as const;

export type ReaderCode =
  | { readonly of: typeof ACTED.done; readonly text: string }
  | { readonly of: typeof ACTED.refused; readonly why: ActRefusal };

/** The reader's code for the company named, as text to hand to a signer, or why the wallet did not make one. */
export async function readerCodeFromTheWallet(
  personId: string,
  company: { readonly label: CompanyLabel; readonly account: AccountAddress },
  appName: string
): Promise<ReaderCode> {
  if (ACCOUNT_ORIGIN === '') return { of: ACTED.refused, why: ACT_REFUSAL.notSetUp };
  try {
    if (!(await keyringFor(personId))) return { of: ACTED.refused, why: ACT_REFUSAL.notSignedIn };
    const view = walletInThisPage(window);
    const dialog = openWalletDialog(view, ACCOUNT_ORIGIN);
    try {
      const code = await askWalletForAJoinCode(
        view,
        ACCOUNT_ORIGIN,
        {
          company: company.label,
          account: company.account,
          person: personId,
          parts: READER_PARTS,
          name: appName,
          rdns: US_TO_A_WALLET.rdns
        },
        dialog
      );
      return { of: ACTED.done, text: writeJoinCode(code) };
    } finally {
      dialog.giveUp();
    }
  } catch (e) {
    return { of: ACTED.refused, why: refusalOf(e) };
  }
}
