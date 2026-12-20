/**
 * What a signer's own device checks before it wraps a vault's secret to a records key: the sealed roster is the only
 * authority on whose key is whose, and the committee is never judged by it.
 */
import type { Account } from '../../../src/core/types.js';
import { type RosterVaultKeys, rosterVaultKeys } from '../../../src/core/vault-keys.js';

type Key = { tag: string; value: string };

const same = (a: Key, b: Key) =>
  a.tag.toLowerCase() === b.tag.toLowerCase() && a.value.toLowerCase() === b.value.toLowerCase();

/**
 * The roster this device opened, as the vault keys it names, with the seats
 * the chain holds that no entry it believes names (`rosterBelievedHere`).
 */
export type Roster = Pick<Account, 'id' | 'signers'> & { readonly notBelieved: readonly string[] };

/**
 * Why nothing is built for a committee from this roster, or null when it names a signer this device believes at every
 * seat the chain holds; the refusal names each such seat and what ends the wait.
 */
export const whyNotWhole = (roster: Roster): string | null => {
  const n = roster.notBelieved.length;
  return n === 0
    ? null
    : `the company's roster, as this device believes it, shows no signer for ${n} seat${n === 1 ? '' : 's'} the ` +
        `company's account holds on the chain (${roster.notBelieved.join(', ')}), so nothing is built for a committee from it. ` +
        'A signer seated there and still waiting to be admitted is admitted from the wallet of a seat that may file the list ' +
        'of signers (Admit a signer). A signer already admitted whose keys are not in the list gives their keys from their ' +
        'own wallet (Give your keys, on the Signers page), and the next seat action of a seat that may file the list folds ' +
        'them in. Once either has happened, reload the page.';
};

/** Whose key a seat holds, from the roster this device opened, or null when the roster names nobody for it. */
export function holderOf(key: Key, roster: Roster): RosterVaultKeys | null {
  return rosterVaultKeys(roster).find((r) => r.keys !== null && same(r.keys.committeeKey, key)) ?? null;
}
