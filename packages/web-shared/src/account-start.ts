/** What a company's account starts from: its constructor's arguments, as the founding device makes them. */
import { companyLabelBytes, readCompanyLabel } from 'midnight-identity/profile/company-label';

import type { Contract } from '../../../contracts/managed/contract/index.js';
import { fromHex } from '../../../src/core/crypto.js';
import { HEX64 } from '../../../src/midnight/directory-change-shape.js';

/** What a company's founding device hands its account's constructor, each commitment made from its own first state. */
export interface AccountStart {
  readonly foundingLeaf: string;
  readonly label: string;
  /** `payKeyCommitmentOf` the company's first pay key. */
  readonly payKeyCommitment: string;
}

/** The compiled account's constructor arguments after its context, so a change to the constructor fails to compile here. */
type AccountConstructorArgs = Parameters<Contract['initialState']> extends [unknown, ...infer A] ? A : never;

/**
 * The account's constructor arguments, in its order.
 * @throws when any part is not one, so nothing is built from it.
 */
export function accountConstructorArgs(start: AccountStart): AccountConstructorArgs {
  const hex32 = (value: string, what: string): Uint8Array => {
    const lower = value.toLowerCase();
    if (!HEX64.test(lower)) throw new Error(`that is not ${what}, so no account was built.`);
    return fromHex(lower);
  };
  const label = readCompanyLabel(start.label);
  if (label === null) throw new Error("that is not a company's label, so no account was built.");
  return [
    hex32(start.foundingLeaf, "the founding signer's seat"),
    companyLabelBytes(label),
    hex32(start.payKeyCommitment, "the company's first pay-key commitment")
  ];
}
