/** A company's pay key of every epoch, reached from one epoch's key through the chain's links and checked against each. */
import { fromHex, type Hex, toHex } from '../core/crypto.js';
import { MAX_FIELD } from './account-constants.js';

/** The account's own pure circuits a link is opened and a key checked with. */
export interface PayKeyLinks {
  earlierSecretOf(kept: Uint8Array, secret: Uint8Array): Uint8Array;
  payKeyCommitmentOf(key: Uint8Array): Uint8Array;
}

/** The account's pay-key epochs as the chain holds them: each epoch's commitment and its link to the key before. */
export interface PayKeyEpochsHeld {
  member(epoch: bigint): boolean;
  lookup(epoch: bigint): { readonly commitment: Uint8Array; readonly earlier: Uint8Array };
}

/** A pay key the chain does not hold for its epoch, or a link asked of an epoch that has none. */
export class PayKeyNotOnTheChain extends Error {
  constructor(
    readonly epoch: number,
    why: string
  ) {
    super(`the company's pay key ${why}, so nothing is built or approved under it.`);
    this.name = 'PayKeyNotOnTheChain';
  }
}

/** The epochs a wallet read off the chain, each commitment beside its link, oldest first, as the account holds them. */
export function payKeyEpochsRead(commitments: readonly string[], links: readonly string[]): PayKeyEpochsHeld {
  if (commitments.length !== links.length)
    throw new PayKeyNotOnTheChain(commitments.length - 1, 'was read without the link the chain keeps beside it');
  const at = commitments.map((c, e) => ({ commitment: fromHex(c as Hex), earlier: fromHex(links[e] as Hex) }));
  return {
    member: (epoch) => epoch >= 0n && epoch < BigInt(at.length),
    lookup: (epoch) => at[Number(epoch)]!
  };
}

const entryOf = (fields: { readonly payKeyEpochs: PayKeyEpochsHeld }, epoch: number) => {
  if (!Number.isSafeInteger(epoch) || epoch < 0 || !fields.payKeyEpochs.member(BigInt(epoch)))
    throw new PayKeyNotOnTheChain(epoch, 'is not on the chain');
  return fields.payKeyEpochs.lookup(BigInt(epoch));
};

/** `key` checked against the commitment the chain holds for `epoch`. */
export function payKeyCheckedAt(
  fields: { readonly payKeyEpochs: PayKeyEpochsHeld },
  circuits: Pick<PayKeyLinks, 'payKeyCommitmentOf'>,
  epoch: number,
  key: Hex
): Hex {
  if (toHex(circuits.payKeyCommitmentOf(fromHex(key))) !== toHex(entryOf(fields, epoch).commitment))
    throw new PayKeyNotOnTheChain(epoch, 'does not open the commitment the chain holds for it');
  return key.toLowerCase() as Hex;
}

/**
 * The pay key of the epoch before `epoch`, opened from the link the chain keeps beside `epoch` and checked against its
 * own commitment. Epoch 0 has no link.
 */
export function earlierPayKeyOf(
  fields: { readonly payKeyEpochs: PayKeyEpochsHeld },
  circuits: PayKeyLinks,
  epoch: number,
  key: Hex
): Hex {
  if (epoch === 0) throw new PayKeyNotOnTheChain(0, 'is the first, and no key comes before it');
  const link = entryOf(fields, epoch).earlier;
  return payKeyCheckedAt(fields, circuits, epoch - 1, toHex(circuits.earlierSecretOf(link, fromHex(key))));
}

/**
 * Every pay key from `held`'s epoch down to epoch 0, each checked against the chain, at its epoch's place; refused by
 * name at the first that does not check, so nothing is built while any epoch's key is missing.
 */
export function payKeysWalkedBack(
  fields: { readonly payKeyEpochs: PayKeyEpochsHeld },
  circuits: PayKeyLinks,
  held: { readonly epoch: number; readonly key: Hex }
): readonly Hex[] {
  const keys: Hex[] = [];
  keys[held.epoch] = payKeyCheckedAt(fields, circuits, held.epoch, held.key);
  for (let epoch = held.epoch; epoch > 0; epoch -= 1)
    keys[epoch - 1] = earlierPayKeyOf(fields, circuits, epoch, keys[epoch]!);
  return keys;
}

/** Of `held`, the key that opens the commitment the chain holds for `epoch`, or null; each held key hashed once. */
export function payKeyAmong(
  fields: { readonly payKeyEpochs: PayKeyEpochsHeld },
  circuits: Pick<PayKeyLinks, 'payKeyCommitmentOf'>,
  epoch: number,
  held: Iterable<string>
): Hex | null {
  const wanted = toHex(entryOf(fields, epoch).commitment);
  for (const key of new Set([...held].map((k) => k.toLowerCase() as Hex)))
    if (toHex(circuits.payKeyCommitmentOf(fromHex(key))) === wanted) return key;
  return null;
}

/** The pay key of chain epoch `epoch` among `keys`, each at its epoch's place; refused by name when none is held. */
export function payKeyHeldAt(keys: readonly (string | null)[], epoch: number): Hex {
  const key = Number.isSafeInteger(epoch) && epoch >= 0 ? keys[epoch] : undefined;
  if (typeof key !== 'string') throw new PayKeyNotOnTheChain(epoch, 'is not held on this device');
  return key.toLowerCase() as Hex;
}

/** Whether a 32-byte link is a field element as the account's circuits read it (little-endian); any other throws in them. */
export const payKeyLinkInTheField = (link: Hex): boolean =>
  fromHex(link).reduceRight((value, byte) => (value << 8n) | BigInt(byte), 0n) <= MAX_FIELD;
