/** How a person is told which of a company's contracts is meant: never by its address, which nobody can tell apart. */

/**
 * @param vaults every vault the account lists on the chain, those adopted and then those retired; undefined when not read
 * @returns the account, or which of its vaults; an address the account does not list is said to be that
 */
export function contractNamed(vaults: readonly string[] | undefined, account: string, address: string): string {
  if (address.toLowerCase() === account.toLowerCase()) return "the company's account";
  if (vaults === undefined) return 'a vault';
  const at = vaults.findIndex((v) => v.toLowerCase() === address.toLowerCase());
  return at < 0
    ? "a vault the company's account does not list"
    : `vault ${at + 1} of the ${vaults.length} on the company's account`;
}
