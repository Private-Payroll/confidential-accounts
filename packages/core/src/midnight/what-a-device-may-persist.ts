/** Which fields of the record a governed call runs against are one signer's own, and so live only in their saved keys. */
import type { AccountPrivateState } from 'vaults-contracts/witnesses';

/** One signer's own material: it lives once, in their encrypted keyring, and is composed into the record in memory. */
export type SignerOnlyField = Extract<keyof AccountPrivateState, 'secretKey' | 'blinding' | 'scope' | 'rights'>;

/** The same fields by name, so a list built from them and the type cannot differ. */
export const SIGNER_ONLY_FIELDS: Record<SignerOnlyField, true> = {
  secretKey: true,
  blinding: true,
  scope: true,
  rights: true
};
