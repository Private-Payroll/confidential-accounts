/** The payslip key as a second device makes it: from a wallet's words alone. */
import { identityFromWords } from 'midnight-identity';
import type { CompanyLabel } from 'midnight-identity/profile/company-label';
import { parseAsk } from 'midnight-identity/profile/request';
import { unlockKeyFor } from 'midnight-identity/profile/unlock';

import type { WrappingKeypair } from './crypto.js';
import { payslipKeypairFrom } from './payslip-key-derive.js';
import { US_TO_A_WALLET } from './wallet-sign-in-ask.js';
import { UNLOCK_PURPOSE, UNLOCK_WINDOW_MS, unlockAsk } from './wallet-unlock.js';

/** The payslip key a wallet rebuilt from its words makes for a company, by the wallet's own code. `atOrigin` must be usable and is
 * no part of the key. */
export function payslipKeypairForWallet(
  words: readonly string[] | string,
  company: CompanyLabel,
  atOrigin: string
): WrappingKeypair {
  const ask = parseAsk(
    unlockAsk({
      ...US_TO_A_WALLET,
      purpose: UNLOCK_PURPOSE,
      /* Neither reaches the key, which could not open an earlier payslip if it moved with them. */
      nonce: 'derivation-has-no-conversation',
      expiresAt: UNLOCK_WINDOW_MS,
      company,
      account: null
    }),
    atOrigin,
    0
  );
  if (ask.kind !== 'unlock') throw new Error(`built a ${ask.kind}, not an unlock`);
  return payslipKeypairFrom(unlockKeyFor(identityFromWords(words), ask));
}
