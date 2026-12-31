/** The public keys and the public address of an account, worked out from its money keys alone. */
import { addressFromKey, DustSecretKey, signatureVerifyingKey, ZswapSecretKeys } from '@midnightntwrk/ledger-v9';
import { UnshieldedAddress } from '@midnightntwrk/wallet-sdk-address-format';
import { bytesToHex } from '@noble/hashes/utils.js';
import { Buffer } from 'buffer';
import type { Identity } from 'midnight-identity';

import { assertWalletAccount } from '../accounts/subwallets.js';
import { NETWORK } from '../config.js';
import type { WalletPart } from './wallet-parts.js';

/** What each part of an account's wallet is known by to anyone. */
export type PublicKeys = Readonly<Record<WalletPart, string>>;

const publicOwnerOf = (night: Uint8Array): string =>
  addressFromKey(signatureVerifyingKey({ tag: 'schnorr', value: bytesToHex(night) }));

/** @throws for an account the pickers do not offer */
export function publicKeysOf(identity: Pick<Identity, 'moneyAt'>, account: number): PublicKeys {
  assertWalletAccount(account);
  const { zswap, night, dust } = identity.moneyAt(account);
  return {
    shielded: ZswapSecretKeys.fromSeed(zswap).coinPublicKey,
    unshielded: publicOwnerOf(night),
    dust: String(DustSecretKey.fromSeed(dust).publicKey)
  };
}

/** The address ordinary NIGHT transfers, and the faucet, pay into: the one the wallet's own keystore gives.
 * @throws for an account the pickers do not offer */
export function unshieldedAddressFor(identity: Pick<Identity, 'moneyAt'>, account: number): string {
  assertWalletAccount(account);
  const address = new UnshieldedAddress(Buffer.from(publicOwnerOf(identity.moneyAt(account).night), 'hex'));
  return UnshieldedAddress.codec.encode(NETWORK, address).asString();
}

/** A public address shortened to its network and both ends of its payload, never only the head. */
export const shortUnshielded = (bech32: string): string => {
  const at = bech32.lastIndexOf('1');
  const payload = at > 0 ? bech32.slice(at + 1) : bech32;
  const network = at > 0 ? bech32.slice(0, at + 1) : '';
  return `${network}${payload.slice(0, 8)}…${payload.slice(-8)}`;
};
