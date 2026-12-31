import { bech32m } from '@scure/base';

import { type NetworkName, NETWORKS } from './network.js';

/**
 * The checks `payeeAddress` makes, for a page that may hold no WebAssembly: the platform's own package loads the
 * ledger. A test holds the two to the same answers.
 */

/** The same four outcomes `wallet/address.ts` names, so a refusal keeps its name. */
export type AddressShapeFailure = 'empty' | 'not-an-address' | 'wrong-kind' | 'wrong-network';

export class AddressShapeError extends Error {
  readonly code: AddressShapeFailure;
  constructor(code: AddressShapeFailure, message: string) {
    super(message);
    this.name = 'AddressShapeError';
    this.code = code;
  }
}

/** What comes out: the canonical string and the two halves, both derived. */
export interface CheckedShieldedAddress {
  /** The address as the platform writes it, re-encoded from what was decoded. */
  readonly bech32: string;
  readonly network: NetworkName;
  /** Who may spend. 32 bytes of lowercase hex. */
  readonly coinPublicKey: string;
  /** Who may read about it. Same decode as `coinPublicKey`. */
  readonly encryptionPublicKey: string;
}

/** What every Midnight address begins with. */
const PREFIX = 'mn';
/** The platform's name for a shielded address. */
const SHIELD_ADDR = 'shield-addr';
/** Each key in an address is this many bytes. */
const KEY_BYTES = 32;
/** What the platform takes as one part of an address's prefix. */
const SEGMENT = /^[A-Za-z1-9-]+$/u;

const hex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/** A mainnet address has no network part at all. */
const segmentFor = (network: NetworkName): string | null => (network === 'mainnet' ? null : network);

/**
 * Checks a shielded address in the order the platform does, so the refusal is the one its decoder would give. The
 * network is always said: a default is how an address for one network reaches another.
 */
export function checkShieldedAddress(bech32: string, network: NetworkName): CheckedShieldedAddress {
  const raw = (bech32 ?? '').trim();
  if (!raw) {
    throw new AddressShapeError('empty', 'an address is required, and this one is empty.');
  }
  if (!(NETWORKS as readonly string[]).includes(network)) {
    /* The caller is wrong here and not the address, so it is not told as a bad address. */
    throw new Error(`"${network}" is not a Midnight network this wallet knows.`);
  }

  let decoded: { prefix: string; bytes: Uint8Array };
  try {
    decoded = bech32m.decodeToBytes(raw);
  } catch (e) {
    throw new AddressShapeError(
      'not-an-address',
      `"${raw}" is not a Midnight address: ${e instanceof Error ? e.message : String(e)}. ` +
        'One looks like mn_shield-addr_<network>1... and carries its own checksum, ' +
        'so a single mistyped character fails here.'
    );
  }

  const [prefix, type, segment] = decoded.prefix.split('_');
  if (prefix !== PREFIX) {
    throw new AddressShapeError('not-an-address', `"${raw}" is not a Midnight address: Expected prefix ${PREFIX}.`);
  }
  if (type === undefined || !SEGMENT.test(type)) {
    throw new AddressShapeError(
      'not-an-address',
      `"${raw}" is not a Midnight address: Segment type: ${String(type)} contains ` + 'disallowed characters.'
    );
  }
  if (segment !== undefined && !SEGMENT.test(segment)) {
    throw new AddressShapeError(
      'not-an-address',
      `"${raw}" is not a Midnight address: Segment network: ${segment} contains ` + 'disallowed characters.'
    );
  }

  /* The kind before the network, as the platform compares them. */
  if (type !== SHIELD_ADDR) {
    throw new AddressShapeError(
      'wrong-kind',
      `"${raw}" is not a payee address: Expected type ${SHIELD_ADDR}, got ${type}. ` +
        'It must be a shield-addr: a coin public key on its own is not enough to pay ' +
        'somebody, because it does not say who may READ the payment.'
    );
  }

  const wanted = segmentFor(network);
  const theirs = segment ?? null;
  if (theirs !== wanted) {
    throw new AddressShapeError(
      'wrong-network',
      `"${raw}" is not an address for ${network}: Expected ${network} address, got ` + `${theirs ?? 'mainnet'} one.`
    );
  }

  /* The platform's decode takes whatever follows the first key as the second, so the length is held here;
   * `payeeAddress` holds it in the same words. */
  if (decoded.bytes.length !== KEY_BYTES * 2) {
    throw new AddressShapeError(
      'wrong-kind',
      `"${raw}" carries ${decoded.bytes.length} bytes and a payee address carries ` +
        `${KEY_BYTES * 2}: ${KEY_BYTES} for the key that may spend and ${KEY_BYTES} for ` +
        'the key that may read.'
    );
  }

  return Object.freeze({
    /* Written again from what was decoded, so what travels is the canonical form. */
    bech32: bech32m.encode(decoded.prefix, bech32m.toWords(decoded.bytes), false),
    network,
    coinPublicKey: hex(decoded.bytes.subarray(0, KEY_BYTES)),
    encryptionPublicKey: hex(decoded.bytes.subarray(KEY_BYTES))
  });
}

/** A public address as the platform writes it, and the one key it carries. */
export interface CheckedUnshieldedAddress {
  /** The address as the platform writes it, re-encoded from what was decoded. */
  readonly bech32: string;
  readonly network: NetworkName;
  /** The address's thirty-two bytes, lowercase hex: whose public coins these are. */
  readonly userAddress: string;
}

/** The platform's name for a public address. */
const ADDR = 'addr';

/** The same checks for a public address, in the same order, for places that tell the two apart without the ledger. */
export function checkUnshieldedAddress(bech32: string, network: NetworkName): CheckedUnshieldedAddress {
  const raw = (bech32 ?? '').trim();
  if (!raw) {
    throw new AddressShapeError('empty', 'an address is required, and this one is empty.');
  }
  if (!(NETWORKS as readonly string[]).includes(network)) {
    throw new Error(`"${network}" is not a Midnight network this wallet knows.`);
  }

  let decoded: { prefix: string; bytes: Uint8Array };
  try {
    decoded = bech32m.decodeToBytes(raw);
  } catch (e) {
    throw new AddressShapeError(
      'not-an-address',
      `"${raw}" is not a Midnight address: ${e instanceof Error ? e.message : String(e)}. ` +
        'A public address looks like mn_addr_<network>1... and carries its own checksum, ' +
        'so a single mistyped character fails here.'
    );
  }

  const [prefix, type, segment] = decoded.prefix.split('_');
  if (
    prefix !== PREFIX ||
    type === undefined ||
    !SEGMENT.test(type) ||
    (segment !== undefined && !SEGMENT.test(segment))
  ) {
    throw new AddressShapeError('not-an-address', `"${raw}" is not a Midnight address.`);
  }
  if (type !== ADDR) {
    throw new AddressShapeError(
      'wrong-kind',
      `"${raw}" is not a public address: Expected type ${ADDR}, got ${type}. ` +
        'This money has no private form, so it can only be paid to a public address, ' +
        'one that starts mn_addr.'
    );
  }
  const wanted = segmentFor(network);
  const theirs = segment ?? null;
  if (theirs !== wanted) {
    throw new AddressShapeError(
      'wrong-network',
      `"${raw}" is not an address for ${network}: Expected ${network} address, got ` + `${theirs ?? 'mainnet'} one.`
    );
  }
  if (decoded.bytes.length !== KEY_BYTES) {
    throw new AddressShapeError(
      'wrong-kind',
      `"${raw}" carries ${decoded.bytes.length} bytes and a public address carries ${KEY_BYTES}.`
    );
  }
  return Object.freeze({
    bech32: bech32m.encode(decoded.prefix, bech32m.toWords(decoded.bytes), false),
    network,
    userAddress: hex(decoded.bytes)
  });
}
