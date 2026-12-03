import {
  type AccountAddress,
  type CompanyLabel,
  readAccountAddress,
  readCompanyLabel,
  readVaultAddress,
  type VaultAddress
} from 'midnight-identity/profile/company-label';

/** The account address `text` spells; throws when it spells none. */
export const accountAddressFrom = (text: string): AccountAddress => {
  const address = readAccountAddress(text);
  if (address === null) throw new Error('this text is not an account address');
  return address;
};

/** The vault address `text` spells; throws when it spells none. */
export const vaultAddressFrom = (text: string): VaultAddress => {
  const address = readVaultAddress(text);
  if (address === null) throw new Error('this text is not a vault address');
  return address;
};

/** The company label `text` spells; throws when it spells none. */
export const companyLabelFrom = (text: string): CompanyLabel => {
  const label = readCompanyLabel(text);
  if (label === null) throw new Error('this text is not a company label');
  return label;
};
