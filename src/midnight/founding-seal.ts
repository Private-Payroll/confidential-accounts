/** Whether a company's founding seat has sealed the pay key to itself, read from the account's own fields. */
import type { Ledger } from '../../contracts/managed/contract/index.js';
import { bytesOfCells, isUsableSealingKey, SEALING_KEY_BYTES } from './on-chain-seal.js';

/** The founding seat's seal on the account: its usable sealing key, a wrap to it, and whether the seal is done. */
export interface FoundingSeal {
  readonly published: boolean;
  readonly wrapped: boolean;
  readonly sealed: boolean;
}

/**
 * The founding seal as the account holds it. It stays sealed once the founding seat has left, since the chain drops
 * the seat's key and wraps with it and records its retirement under `retiredSeatKeyOf(leaf)` in the same call.
 */
export function foundingSealIn(
  fields: Pick<Ledger, 'sealingKeys' | 'seatWraps' | 'signerRoles'>,
  leaf: Uint8Array,
  retiredSeatKeyOf: (leaf: Uint8Array) => Uint8Array
): FoundingSeal {
  const published =
    fields.sealingKeys.member(leaf) &&
    isUsableSealingKey(bytesOfCells(fields.sealingKeys.lookup(leaf), SEALING_KEY_BYTES));
  const wrapped = fields.seatWraps.member(leaf);
  const retired = fields.signerRoles.member(retiredSeatKeyOf(leaf));
  return { published, wrapped, sealed: (published && wrapped) || retired };
}
