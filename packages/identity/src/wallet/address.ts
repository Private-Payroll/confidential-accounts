import { ZswapSecretKeys } from '@midnightntwrk/ledger-v9';
import {
  MidnightBech32m,
  ShieldedAddress,
  ShieldedCoinPublicKey,
  ShieldedEncryptionPublicKey
} from '@midnightntwrk/wallet-sdk-address-format';

import type { MoneyKey } from '../keys/derivation.js';
import type { NetworkName } from './network.js';

/**
 * Where somebody is paid, as one value: the key that may spend and the key that may read come out of one decode.
 * Held apart they could disagree, and a payment would settle into a coin its owner's wallet never shows.
 */

/* The brand never leaves this module, so nowhere else, tests included, can write a `PayeeAddress` by hand. */
declare const payeeBrand: unique symbol;

export interface PayeeAddress {
  readonly [payeeBrand]: true;
  /** The one canonical value: what is stored, shown, pasted and compared. */
  readonly bech32: string;
  /** The network this address is FOR. Part of the string; kept for messages. */
  readonly network: NetworkName;
  /** Who may spend. 32 bytes of lowercase hex. Derived, never supplied. */
  readonly coinPublicKey: string;
  /** Who may read about it. Same decode as `coinPublicKey`. */
  readonly encryptionPublicKey: string;
}

export type AddressFailure = 'empty' | 'not-an-address' | 'wrong-kind' | 'wrong-network';

export class AddressError extends Error {
  readonly code: AddressFailure;
  constructor(code: AddressFailure, message: string) {
    super(message);
    this.name = 'AddressError';
    this.code = code;
  }
}

/** Each of an address's two keys is this many bytes. */
const KEY_BYTES = 32;

const build = (address: ShieldedAddress, bech32: string, network: NetworkName): PayeeAddress =>
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the brand exists only in the types, and this is where it is given
  Object.freeze({
    bech32,
    network,
    /* One decode, both halves, one expression. This is the whole invariant. */
    coinPublicKey: address.coinPublicKey.toHexString(),
    encryptionPublicKey: address.encryptionPublicKey.toHexString()
  }) as PayeeAddress;

/**
 * Reads an address that came from outside: its checksum, its kind, its network and its length. The network is always
 * said: a default is how an address for one network reaches another.
 * @throws AddressError
 */
export function payeeAddress(bech32: string, network: NetworkName): PayeeAddress {
  const raw = (bech32 ?? '').trim();
  if (!raw) {
    throw new AddressError('empty', 'an address is required, and this one is empty.');
  }

  let parsed: MidnightBech32m;
  try {
    parsed = MidnightBech32m.parse(raw);
  } catch (e) {
    /* Names the value rather than repeating the library's message alone: the
     * one thing the reader needs is WHICH value was rejected. */
    throw new AddressError(
      'not-an-address',
      `"${raw}" is not a Midnight address: ${e instanceof Error ? e.message : String(e)}. ` +
        'One looks like mn_shield-addr_<network>1... and carries its own checksum, ' +
        'so a single mistyped character fails here.'
    );
  }

  /* Measured before the decode, whose own refusal does not say how many bytes the string carries. */
  if (parsed.type === ShieldedAddress.codec.type && parsed.data.length !== KEY_BYTES * 2) {
    throw new AddressError(
      'wrong-kind',
      `"${raw}" carries ${parsed.data.length} bytes and a payee address carries ` +
        `${KEY_BYTES * 2}: ${KEY_BYTES} for the key that may spend and ${KEY_BYTES} for ` +
        'the key that may read.'
    );
  }

  let address: ShieldedAddress;
  try {
    address = parsed.decode(ShieldedAddress, network);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    /* The platform compares the kind first and the network second, so an address of the right kind is for another
     * network. They are different mistakes to a person. */
    const elsewhere = parsed.type === ShieldedAddress.codec.type;
    throw new AddressError(
      elsewhere ? 'wrong-network' : 'wrong-kind',
      elsewhere
        ? `"${raw}" is not an address for ${network}: ${message}.`
        : `"${raw}" is not a payee address: ${message}. It must be a shield-addr: ` +
            'a coin public key on its own is not enough to pay somebody, because it does ' +
            'not say who may READ the payment.'
    );
  }

  return build(address, parsed.asString(), network);
}

/**
 * The address of this wallet's own money key. It takes a `MoneyKey`, because an authority key makes a valid
 * address that the wallet never scans; what it made is read again as any other is.
 */
export function addressFor(zswapKey: MoneyKey, network: NetworkName): PayeeAddress {
  const keys = ZswapSecretKeys.fromSeed(zswapKey);
  const address = new ShieldedAddress(
    ShieldedCoinPublicKey.fromHexString(keys.coinPublicKey),
    ShieldedEncryptionPublicKey.fromHexString(keys.encryptionPublicKey)
  );
  return payeeAddress(MidnightBech32m.encode(network, address).asString(), network);
}

/** Two addresses are the same payee when they are the same value. */
export const samePayee = (a: PayeeAddress, b: PayeeAddress): boolean => a.bech32 === b.bech32;

/**
 * An address as a person checks it before money moves: both ends, because every address on a network begins
 * alike.
 */
export const shortPayee = (a: PayeeAddress): string => {
  /* The part every address of a network shares is skipped, so the head shown is of this address. */
  const at = a.bech32.lastIndexOf('1');
  const payload = at > 0 ? a.bech32.slice(at + 1) : a.bech32;
  const network = at > 0 ? a.bech32.slice(0, at + 1) : '';
  return `${network}${payload.slice(0, 8)}…${payload.slice(-8)}`;
};
