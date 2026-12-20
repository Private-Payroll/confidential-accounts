/** Reading an account's 64-bit counts as numbers, with no ledger loaded, so service modules can use it. */

export const NOT_AN_ACCOUNT = "that contract's state is not laid out as a company's account.";

/**
 * A count or bar the account holds as a 64-bit number, as a JavaScript number.
 * @throws when it is past what a number holds exactly, which no account's count reaches.
 */
export function countIn(value: bigint): number {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(NOT_AN_ACCOUNT);
  return Number(value);
}
