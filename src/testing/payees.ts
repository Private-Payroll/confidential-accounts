/** Payees and pay records for tests, made from the bytes a test already has. */
import {
  MidnightBech32m,
  ShieldedAddress,
  ShieldedCoinPublicKey,
  ShieldedEncryptionPublicKey
} from '@midnightntwrk/wallet-sdk-address-format';

import { type Hex, toHex } from '../core/crypto.js';
import type { NetworkName } from '../midnight/network.js';
import {
  type Payee,
  type PayeeAddress,
  payeeAddress,
  requireHex32,
  type UnshieldedPayeeAddress,
  unshieldedPayeeAddressFromKeys
} from '../midnight/payee-address.js';
import type { PayRecord, PayRecords } from '../midnight/run-keys.js';

/**
 * A private payee address from a coin key and an encryption key, parsed back from its own encoding.
 * Warning: two keys of one type transpose silently, so they are named fields; swapped, the money goes to a key nobody spends.
 */
export function payeeAddressFromKeys(
  keys: { coinPublicKey: Hex; encryptionPublicKey: Hex },
  network: NetworkName
): PayeeAddress {
  const { coinPublicKey, encryptionPublicKey } = keys;
  requireHex32(coinPublicKey, 'coin public key');
  requireHex32(encryptionPublicKey, 'encryption public key');
  /* Each half is checked for its length only: 32 arbitrary bytes encode, decode and compare equal as an address. */
  const address = new ShieldedAddress(
    ShieldedCoinPublicKey.fromHexString(coinPublicKey),
    ShieldedEncryptionPublicKey.fromHexString(encryptionPublicKey)
  );
  return payeeAddress(MidnightBech32m.encode(network, address).asString(), network);
}

/**
 * A private payee for tests from the coin-key bytes a test already has.
 * The encryption key is derived from the coin key and never equal to it, so a crossed pair stays visible to a test.
 */
export const payeeFor = (
  coinKey: Uint8Array | Hex,
  /* Required, never defaulted: an address is only meaningful on one network. */
  network: Parameters<typeof payeeAddressFromKeys>[1]
): PayeeAddress => {
  const bytes =
    typeof coinKey === 'string' ? Uint8Array.from(coinKey.match(/../g)!.map((b) => parseInt(b, 16))) : coinKey;
  return payeeAddressFromKeys(
    {
      coinPublicKey: toHex(bytes),
      encryptionPublicKey: toHex(Uint8Array.from(bytes, (b) => b ^ 0x5a))
    },
    network
  );
};

/**
 * A public payee for tests from the same bytes a test already has.
 * Built from the same 32 bytes as `payeeFor`'s, so a test of the two key spaces is not passed by bytes that differ.
 */
export const unshieldedPayeeFor = (
  userAddress: Uint8Array | Hex,
  network: Parameters<typeof unshieldedPayeeAddressFromKeys>[1]
): UnshieldedPayeeAddress => {
  const bytes =
    typeof userAddress === 'string'
      ? Uint8Array.from(userAddress.match(/../g)!.map((b) => parseInt(b, 16)))
      : userAddress;
  return unshieldedPayeeAddressFromKeys({ userAddress: toHex(bytes) }, network);
};

/** A roster payee narrowed to the private kind; throws on a public one rather than casting. */
export const privatePayee = (p: Payee | null | undefined): PayeeAddress => {
  if (p == null) {
    throw new Error('there is no address here, and this test is about a private payee');
  }
  if (p.kind !== 'shielded') {
    throw new Error(`this payee is ${p.kind}, and this test is about a private one`);
  }
  return p;
};

/** A pay-record key for tests that are not about whose key it is. */
export const TEST_PAY_KEY: Hex = '5a'.repeat(32);

/** What each payment of a test run is for: a different person at each position, one month and kind, each the first. */
export const payFor = (
  payments: readonly unknown[],
  opts: { month?: string; kind?: string; key?: Hex; people?: readonly string[]; occurrence?: number } = {}
): PayRecords => ({
  key: opts.key ?? TEST_PAY_KEY,
  records: payments.map((_, i): PayRecord => ({
    person: opts.people?.[i] ?? `person-${i}`,
    month: opts.month ?? '2026-09',
    kind: opts.kind ?? 'salary',
    occurrence: opts.occurrence ?? 0
  }))
});
