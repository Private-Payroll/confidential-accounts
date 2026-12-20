/** What a signer is shown when the company's account address an ask names is not a contract address. */
import { CompactError, isContractAddress } from '@midnight-ntwrk/compact-runtime';

export const COMPANY_ADDRESS_NOT_VALID =
  "this company's account address is not valid, so nothing was built or sent. Reload the page and open the company again from your wallet.";

/** The runtime's refusal of a company's account address, in the words a signer reads; the runtime's error is its cause. */
export class CompanyAddressNotValid extends Error {
  constructor(cause: unknown) {
    super(COMPANY_ADDRESS_NOT_VALID, { cause });
    this.name = 'CompanyAddressNotValid';
  }
}

/**
 * The signer's refusal when `e` is the runtime refusing `address`.
 *
 * @param address The company's account address the ask named, or undefined when it named none.
 * @param e What the build threw.
 * @returns The refusal, or null for any other failure.
 */
export const companyAddressRefusal = (address: unknown, e: unknown): CompanyAddressNotValid | null =>
  address !== undefined && CompactError.is(e) && !isContractAddress(address) ? new CompanyAddressNotValid(e) : null;
