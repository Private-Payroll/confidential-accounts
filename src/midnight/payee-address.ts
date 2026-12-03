/**
 * Payee addresses, private and public, each one parsed value whose keys come out of one decode and cannot disagree.
 * Warning: a private payee paid with the wrong encryption key is paid into a coin their wallet never shows them.
 */
import { MidnightBech32m, ShieldedAddress, UnshieldedAddress } from '@midnightntwrk/wallet-sdk-address-format';

import type { Hex } from '../core/crypto.js';
import { messageOf } from '../core/what-was-thrown.js';
import type { NetworkName } from './network.js';

/* Module-private, so a `PayeeAddress` cannot be written as an object literal anywhere else, tests included. */
declare const payeeBrand: unique symbol;
declare const unshieldedPayeeBrand: unique symbol;

export interface PayeeAddress {
  readonly [payeeBrand]: true;
  /** Which kind of money this payee is paid in, derived from the decode and never supplied. */
  readonly kind: 'shielded';
  /** The one canonical value: what is stored, shown, pasted and compared. */
  readonly bech32: string;
  /** The network this address is for; part of the string, kept for messages. */
  readonly network: NetworkName;
  /** Who may spend: 32 bytes of hex, from the same decode as `encryptionPublicKey`. */
  readonly coinPublicKey: Hex;
  /** Who may read about the payment: 32 bytes of hex, from the same decode as `coinPublicKey`. */
  readonly encryptionPublicKey: Hex;
}

const HEX32 = /^[0-9a-f]{64}$/;

/** 32 bytes of lowercase hex, or a refusal naming which half was wrong. */
export const requireHex32 = (key: string | undefined, what: string): Hex => {
  if (key === undefined || !HEX32.test(key)) {
    throw new Error(`the ${what} must be 32 bytes of lowercase hex; got ${key ? `"${key}"` : 'nothing'}`);
  }
  return key;
};

/** A payee's fields with the brand left off: what the constructors below check before they hand one out. */
type Unbranded<T> = Omit<T, typeof payeeBrand | typeof unshieldedPayeeBrand>;

function assertPayeeAddress(p: Unbranded<PayeeAddress>): asserts p is PayeeAddress {
  requireHex32(p.coinPublicKey, 'coin public key');
  requireHex32(p.encryptionPublicKey, 'encryption public key');
}

/**
 * Freezes a decoded address with both halves checked to be 32 bytes.
 * The SDK checks only the coin half's width; a bad encryption half would otherwise be refused only when a payment is built.
 */
const build = (address: ShieldedAddress, bech32: string, network: NetworkName): PayeeAddress => {
  const payee = Object.freeze({
    kind: 'shielded' as const,
    bech32,
    network,
    coinPublicKey: address.coinPublicKey.toHexString(),
    encryptionPublicKey: address.encryptionPublicKey.toHexString()
  });
  assertPayeeAddress(payee);
  return payee;
};

/**
 * Parses an address as it enters: its checksum, its type and its network are checked by the platform's codec.
 * @throws when the string is not a private payee address for `network`.
 */
export function payeeAddress(bech32: string, network: NetworkName): PayeeAddress {
  const raw = (bech32 ?? '').trim();
  if (!raw) throw new Error('a payee address is required, and this one is empty');

  let parsed: MidnightBech32m;
  try {
    parsed = MidnightBech32m.parse(raw);
  } catch (e) {
    /* Names the rejected value: a bech32m failure that does not sends somebody to the wrong field. */
    throw new Error(
      `"${raw}" is not a Midnight address: ${messageOf(e)}. ` +
        'A payee address looks like mn_shield-addr_<network>1... and carries its own checksum.',
      { cause: e }
    );
  }

  let address: ShieldedAddress;
  try {
    address = parsed.decode(ShieldedAddress, network);
  } catch (e) {
    throw new Error(
      `"${raw}" is not a payee address for ${network}: ${messageOf(e)}. ` +
        'It must be a shield-addr — a coin public key on its own is not enough to pay somebody, ' +
        'because it does not say who may READ the payment.',
      { cause: e }
    );
  }

  return build(address, parsed.asString(), network);
}

/**
 * A public payee: one user address, of the same width as a coin public key but in another key space.
 * Warning: a public payment to an address in the wrong key space is lost for good.
 */
export interface UnshieldedPayeeAddress {
  readonly [unshieldedPayeeBrand]: true;
  /** Derived from the decode, never supplied. */
  readonly kind: 'unshielded';
  /** The one canonical value: what is stored, shown, pasted and compared. */
  readonly bech32: string;
  /** The network this address is for; part of the string, kept for messages. */
  readonly network: NetworkName;
  /** Who may spend it: a user address, not a coin public key. */
  readonly userAddress: Hex;
}

function assertUnshieldedPayeeAddress(p: Unbranded<UnshieldedPayeeAddress>): asserts p is UnshieldedPayeeAddress {
  requireHex32(p.userAddress, 'user address');
}

/** A payee of either kind; a union, so reading `coinPublicKey` off a public payee does not compile. */
export type Payee = PayeeAddress | UnshieldedPayeeAddress;

/** The two kinds of money a vault holds, named once. */
export type PayeeKind = Payee['kind'];

/** The 32 bytes that go to a circuit and into the details commitment, for either kind. */
export const recipientOf = (p: Payee): Hex => (p.kind === 'shielded' ? p.coinPublicKey : p.userAddress);

/**
 * Parses a public payee address with the same three platform checks; a private address handed here throws.
 * @throws when the string is not a public payee address for `network`.
 */
export function unshieldedPayeeAddress(bech32: string, network: NetworkName): UnshieldedPayeeAddress {
  const raw = (bech32 ?? '').trim();
  if (!raw) throw new Error('a payee address is required, and this one is empty');

  let parsed: MidnightBech32m;
  try {
    parsed = MidnightBech32m.parse(raw);
  } catch (e) {
    throw new Error(
      `"${raw}" is not a Midnight address: ${messageOf(e)}. ` +
        'A public payee address looks like mn_addr_<network>1... and carries its own checksum.',
      { cause: e }
    );
  }

  let address: UnshieldedAddress;
  try {
    address = parsed.decode(UnshieldedAddress, network);
  } catch (e) {
    /* Names the two reachable causes, the network and the kind, in words a person can act on. */
    throw new Error(
      `"${raw}" is not a public payee address for ${network}: ${messageOf(e)}. ` +
        'A public payee address starts with mn_addr_ and is for one network only. ' +
        'An mn_shield-addr_ is a private payee and cannot be paid this way. ' +
        'The money would go to an address nobody holds the key for, and nothing can bring ' +
        'it back.',
      { cause: e }
    );
  }

  const payee = Object.freeze({
    kind: 'unshielded' as const,
    bech32: parsed.asString(),
    network,
    userAddress: address.hexString
  });
  assertUnshieldedPayeeAddress(payee);
  return payee;
}

/** A public payee from a user address a wallet or device holds, parsed back from its own encoding. */
export function unshieldedPayeeAddressFromKeys(
  keys: { userAddress: Hex },
  network: NetworkName
): UnshieldedPayeeAddress {
  const { userAddress } = keys;
  if (!HEX32.test(userAddress ?? '')) {
    throw new Error(
      'the user address must be 32 bytes of lowercase hex; got ' + (userAddress ? `"${userAddress}"` : 'nothing')
    );
  }
  /* Checked for its width only: nobody can check that anyone holds this address, so the signers approve it in the leaf. */
  const address = new UnshieldedAddress(Buffer.from(userAddress, 'hex'));
  return unshieldedPayeeAddress(MidnightBech32m.encode(network, address).asString(), network);
}

/**
 * Parses a pasted address into a payee of the kind its type segment says; the kind is read, never asked for.
 * @throws when the address is neither a private nor a public payee.
 */
export function payeeOf(bech32: string, network: NetworkName): Payee {
  const raw = (bech32 ?? '').trim();
  if (!raw) throw new Error('a payee address is required, and this one is empty');

  let type: string;
  try {
    type = MidnightBech32m.parse(raw).type;
  } catch (e) {
    throw new Error(
      `"${raw}" is not a Midnight address: ${messageOf(e)}. A payee address looks like ` +
        'mn_shield-addr_<network>1... (private) or mn_addr_<network>1... (public), and carries ' +
        'its own checksum.',
      { cause: e }
    );
  }

  if (type === ShieldedAddress.codec.type) return payeeAddress(raw, network);
  if (type === UnshieldedAddress.codec.type) return unshieldedPayeeAddress(raw, network);
  /* A person reads this: it names the two prefixes that can be paid. */
  throw new Error(
    `"${raw}" is a Midnight ${type} address, and it is not a payee. A payee address starts ` +
      'with mn_shield-addr_ for a private payment, or mn_addr_ for a public one. ' +
      'Nothing else can receive money.'
  );
}

/** Two addresses are the same payee when they are the same value. */
export const samePayee = (a: Payee, b: Payee): boolean => a.bech32 === b.bech32;

/** An address shortened for a person to check, with its start and its end, since every address on a network shares its prefix. */
export const shortPayee = (a: Payee): string => `${a.bech32.slice(0, 18)}…${a.bech32.slice(-8)}`;
