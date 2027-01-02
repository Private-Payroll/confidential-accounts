/** Opens what the on-chain seal sealed; only the wallet loads it, since opening takes a seat's sealing secret. */
import { gcm } from '@noble/ciphers/aes.js';
import { ml_kem768_x25519 } from '@noble/post-quantum/hybrid.js';

import { fromHex, type Hex, toHex } from '../core/crypto.js';
import { RefusedBecause } from '../core/refused-because.js';
import {
  bytes32,
  bytesOfCells,
  CELL_BYTES,
  ChainCellsRefused,
  contextOf,
  KEY_BYTES,
  keyOf,
  SEAL_FORMAT,
  SEALED_KEY_BYTES,
  sealedLengthOf,
  SECRET_COPY_CELLS
} from './on-chain-seal.js';

/** Thrown when a sealed value cannot be opened; nothing is read from it. */
export class SealUnopened extends RefusedBecause {
  constructor(why: string, options?: ErrorOptions) {
    super(`this sealed value could not be opened: ${why}.`, 'Nothing was read from it.', options);
    this.name = 'SealUnopened';
  }
}

/** Opens a sealed value of a known plaintext length, checking its length and format tag before anything else. */
export function openSealed(input: {
  readonly sealed: Uint8Array;
  readonly secretKey: Uint8Array;
  readonly context: Uint8Array;
  readonly plaintextBytes: number;
}): Uint8Array {
  const { sealed } = input;
  if (sealed.length !== sealedLengthOf(input.plaintextBytes))
    throw new SealUnopened(
      `it is ${sealed.length} bytes, not the ${sealedLengthOf(input.plaintextBytes)} its form takes`
    );
  if (sealed[0] !== SEAL_FORMAT) throw new SealUnopened('it is in a form this device does not know');
  const end = 1 + ml_kem768_x25519.lengths.cipherText!;
  try {
    const shared = ml_kem768_x25519.decapsulate(sealed.subarray(1, end), input.secretKey);
    const key = keyOf(shared, input.context);
    shared.fill(0);
    return gcm(key, new Uint8Array(12), input.context).decrypt(sealed.subarray(end));
  } catch (e) {
    throw new SealUnopened('it is not sealed to this key for this place', { cause: e });
  }
}

/**
 * Puts a sealed copy together from its cells. It is refused as unopened when they are not the right cells, or are not
 * zero after the seal.
 */
function sealedCopyIn(parts: readonly Uint8Array[]): Uint8Array {
  try {
    return bytesOfCells(parts, SEALED_KEY_BYTES);
  } catch (e) {
    if (!(e instanceof ChainCellsRefused)) throw e;
    throw new SealUnopened(`it is not ${SECRET_COPY_CELLS} cells of ${CELL_BYTES} bytes, zero past the seal`, {
      cause: e
    });
  }
}

/** Opens one seat's sealed copy of a vault's secret with that seat's sealing secret key. */
export function openSecretCopy(input: {
  readonly vault: Hex;
  readonly parts: readonly Uint8Array[];
  readonly reader: Hex;
  readonly sealingSecret: Uint8Array;
}): Hex {
  const secret = openSealed({
    sealed: sealedCopyIn(input.parts),
    secretKey: input.sealingSecret,
    context: contextOf(bytes32('vault', input.vault), bytes32('seat', input.reader)),
    plaintextBytes: KEY_BYTES
  });
  if (secret.every((b) => b === 0)) throw new SealUnopened('it does not hold a secret');
  return toHex(secret);
}

/**
 * Opens a pay key sealed to `leaf` at `account` with that seat's sealing secret. Returns the key, or null when it is
 * not sealed to that seat.
 */
export const payKeyOpenerOf =
  (secretKey: Uint8Array, at: { readonly account: Hex; readonly leaf: Hex }) =>
  (sealed: Hex): Hex | null => {
    try {
      const context = contextOf(bytes32('account', at.account), bytes32('seat', at.leaf));
      return toHex(openSealed({ sealed: fromHex(sealed), secretKey, context, plaintextBytes: KEY_BYTES }));
    } catch (e) {
      if (e instanceof SealUnopened) return null;
      throw e;
    }
  };
