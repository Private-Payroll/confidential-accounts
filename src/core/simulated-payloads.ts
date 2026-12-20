/** The simulated halves of the contract's payloads and derivations, each domain separated as the contract's is. */
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';

import { fromHex as fromHexKey, type Hex, toHex, utf8 } from './crypto.js';

/** The simulated half of the contract's `signerInvitePayload`, domain separated so an approval to pay cannot seat anybody. */
export const simulatedSignerInvitePayload = (address: Hex, scope: Hex, newThreshold: number): Hex =>
  toHex(sha256(utf8('midnight-accounts:invite-signer:' + address + ':' + scope + ':' + newThreshold)));

/** The SIMULATED half of the contract's `inviteAddressOf`: a commitment to a coin public key under a salt. */
export const simulatedInviteAddressOf = (coinPublicKey: Hex, salt: Hex): Hex =>
  toHex(hmac(sha256, fromHexKey(salt), utf8('invite-address:' + coinPublicKey)));

/** The simulated half of the contract's `assetBlindingOf`: a company's fixed asset blinding, from its first pay key. */
export const simulatedAssetBlindingOf = (firstPayKey: Hex): Hex =>
  toHex(hmac(sha256, fromHexKey(firstPayKey), utf8('simulated-asset-blinding')));

/** The SIMULATED half of the contract's `coinPublicKeyOf`. */
export const simulatedCoinPublicKeyOf = (coinSecretKey: Hex): Hex =>
  toHex(sha256(utf8('simulated-coin-pk:' + coinSecretKey)));

/** The simulated half of the contract's `removeAndSetThresholdPayload`, separated so an approval to seat cannot remove. */
export const simulatedSignerRemovePayload = (removedLeaf: Hex, newThreshold: number, retirement: Hex): Hex =>
  toHex(sha256(utf8('midnight-accounts:remove-thresh:' + removedLeaf + ':' + newThreshold + ':' + retirement)));

/** The simulated half of the contract's `setThresholdPayload`, separated from the payment, seat and removal payloads. */
export const simulatedSignerThresholdPayload = (newThreshold: number): Hex =>
  toHex(sha256(utf8('midnight-accounts:set-threshold:' + newThreshold)));

/**
 * The simulated half of `setVaultThresholdPayload`, with its own domain so moving one vault's bar cannot move the account's.
 * The vault is in the payload (the vault it is about) as well as in the id (`noVault()`, the vault it is for).
 */
export const simulatedVaultThresholdPayload = (vault: Hex, newThreshold: number): Hex =>
  toHex(sha256(utf8('midnight-accounts:vault-thresh:' + vault + ':' + newThreshold)));

/**
 * What the simulated ledger stores beside an open company change: the contract's `companyChangeMark()`, its text's
 * own bytes padded to 32 as the contract's `pad(32, ...)` writes them.
 */
export const SIMULATED_COMPANY_CHANGE_MARK: Hex = (() => {
  const padded = new Uint8Array(32);
  padded.set(utf8('midnight-accounts:company-change'));
  return toHex(padded);
})();
