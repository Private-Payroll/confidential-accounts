/** What a call to a private registry must be before it is paid for or sent, and whether a registry is held by no one. */
import { bare, type SubmittedTransaction } from '../midnight/account-deploy.js';
import type { AuthorityRead } from '../midnight/contract-authority-read.js';
import { refusalForProven, refusalUnlessOnlyACallTo } from './proven-submission.js';

/** The registry's one write, as its contract names it. */
export const REGISTRY_PUT = 'put';

/** Whether `address` is one of the registries the network lists. */
export const isListedRegistry = (registries: readonly string[] | undefined, address: string): boolean =>
  (registries ?? []).some((r) => bare(r) === bare(address));

/** Why `tx` is not one `put` to the registry at `registry` moving nothing, or null when it is. */
export const registryPutRefusal = (tx: SubmittedTransaction, registry: string): string | null =>
  refusalForProven(tx, registry) ?? refusalUnlessOnlyACallTo(tx, REGISTRY_PUT);

/**
 * Null when the chain shows the registry held by no keys at threshold exactly one, the authority a contract starts
 * with; otherwise why someone could change its rules, an authority that could not be read included.
 */
export function registryAuthorityRefusal(read: AuthorityRead): string | null {
  if (read.state !== 'read') return `the registry's authority could not be read back (${read.why})`;
  const { committee, threshold, shape } = read.authority;
  if (shape !== 'no-one' || threshold !== 1) {
    return (
      `the registry at ${read.address} is held by ${committee.length} key(s) at threshold ${threshold}, ` +
      'not by no keys at threshold one, so someone could change its rules. Do not record this address.'
    );
  }
  return null;
}
