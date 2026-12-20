import { addressFor } from 'midnight-identity';
import type { Identity } from 'midnight-identity/keys/derivation';
import { checkShieldedAddress } from 'midnight-identity/wallet/address-shape';

import type { NetworkName } from '../../../../src/midnight/network.js';
import { WALLET_ACCOUNTS } from '../accounts/subwallets.js';

// Whether the address typed carries a coin key this wallet's own private addresses carry: the seat goes to whoever
// holds the coin key, whatever encryption key the address is written with, so only the coin key is compared.
export const holdsTheCoinKeyOf = (identity: Identity, network: NetworkName, address: string): boolean => {
  let typed: string;
  try {
    typed = String(checkShieldedAddress(address.trim(), network).coinPublicKey).toLowerCase();
  } catch {
    return false;
  }
  return WALLET_ACCOUNTS.some((account) => {
    const own = addressFor(identity.moneyAt(account).zswap, network).bech32;
    return String(checkShieldedAddress(own, network).coinPublicKey).toLowerCase() === typed;
  });
};
