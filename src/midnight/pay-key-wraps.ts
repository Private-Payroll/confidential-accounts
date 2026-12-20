/** Who holds the company's newest pay key sealed on the chain, read from the account's own fields. */
import type { Ledger } from '../../contracts/managed/contract/index.js';
import { fromHex, type Hex, toHex } from '../core/crypto.js';
import {
  bytesOfCells,
  ChainCellsRefused,
  isSealedKey,
  publishedSealingKeyFrom,
  SEALED_KEY_BYTES,
  SEALING_KEY_BYTES,
  sealPayKeyTo
} from './on-chain-seal.js';
import { payKeyEpochsRead, type PayKeyLinks, payKeysWalkedBack } from './pay-key-epochs.js';
import { runsPastTheirTime } from './proposal-past-its-time.js';

/** One seated leaf as the chain holds it: its published sealing key, if any, and every wrap sealed to it. */
export interface SeatOnTheChain {
  readonly leaf: Hex;
  readonly sealingKey: Hex | null;
  readonly wraps: readonly Hex[];
}

/** The newest epoch's number and commitment, every seated leaf, and the runs open, as a device reads them off the account. */
export interface PayKeyWrapsRead {
  readonly newest: { readonly epoch: number; readonly commitment: Hex } | null;
  readonly seats: readonly SeatOnTheChain[];
  /** The runs the account holds open; the pay key changes only once none is. */
  readonly openRuns: number;
  /** The open runs surely past their window, which any device may close so they no longer hold the change. */
  readonly runsPastTheirTime: readonly Hex[];
}

/** Opens one pay key sealed to this seat at the account, with the seat's own sealing secret; null when it is not. */
export type OwnPayKeyOpener = (sealed: Hex) => Hex | null | Promise<Hex | null>;

/** The newest epoch's pay key and its number, as a seat holding it hands it to `sealToSeat`. */
export interface NewestPayKey {
  readonly epoch: number;
  readonly key: Hex;
}

/* A wrap whose cells hold more than one sealed key is one that does not open, so it is passed over like one. */
const wrapIn = (cells: readonly Uint8Array[]): Hex[] => {
  try {
    return [toHex(bytesOfCells(cells, SEALED_KEY_BYTES))];
  } catch (e) {
    if (e instanceof ChainCellsRefused) return [];
    throw e;
  }
};

/** Every wrap the account holds sealed to `leaf`, each as hex, from its fields; none for a leaf holding none. */
export const wrapsSealedTo = (fields: Pick<Ledger, 'seatWraps'>, leaf: Uint8Array): Hex[] =>
  fields.seatWraps.member(leaf) ? [...fields.seatWraps.lookup(leaf)].flatMap(([, w]) => wrapIn(w)) : [];

/**
 * The account's count of open runs as a number.
 * @throws RangeError past the integers a number holds exactly, so no count is ever rounded
 */
const openRunsOf = (count: bigint): number => {
  if (count > BigInt(Number.MAX_SAFE_INTEGER))
    throw new RangeError(`the account says ${count} runs are open, past what this device counts exactly`);
  return Number(count);
};

/** The pay key's newest epoch, every seated leaf's key and wraps, and the runs open, from the account's fields. */
export function payKeyWrapsIn(
  fields: Pick<Ledger, 'payKeyEpochs' | 'signerLeaves' | 'sealingKeys' | 'seatWraps' | 'openRuns' | 'proposals'>,
  nowSeconds = BigInt(Math.floor(Date.now() / 1000))
): PayKeyWrapsRead {
  const epochs = fields.payKeyEpochs.size();
  const newest =
    epochs === 0n
      ? null
      : { epoch: Number(epochs - 1n), commitment: toHex(fields.payKeyEpochs.lookup(epochs - 1n).commitment) };
  const seats = [...fields.signerLeaves].map((leaf) => ({
    leaf: toHex(leaf),
    sealingKey: fields.sealingKeys.member(leaf)
      ? toHex(bytesOfCells(fields.sealingKeys.lookup(leaf), SEALING_KEY_BYTES))
      : null,
    wraps: wrapsSealedTo(fields, leaf)
  }));
  return {
    newest,
    seats,
    openRuns: openRunsOf(fields.openRuns),
    runsPastTheirTime: runsPastTheirTime(fields, nowSeconds)
  };
}

/**
 * Of this seat's own wraps on the chain, the pay key that opens to `commitment`, or null when none does.
 * A wrap not of a sealed key's length and format tag is never opened: any seat may write bytes under another's leaf.
 * @param commitmentOf the contract's own `payKeyCommitmentOf`
 */
export async function ownPayKeyIn(
  wraps: readonly string[],
  commitment: string,
  open: OwnPayKeyOpener,
  commitmentOf: (key: Uint8Array) => Uint8Array
): Promise<Hex | null> {
  for (const sealed of wraps) {
    if (!isSealedKey(sealed)) continue;
    const key = await open(sealed.toLowerCase() as Hex);
    if (key !== null && toHex(commitmentOf(fromHex(key))) === commitment.toLowerCase()) return key.toLowerCase() as Hex;
  }
  return null;
}

/** The chain's pay-key epochs as a seat reads them: each epoch's commitment and earlier link, and this seat's own wraps. */
export interface PayKeyChainRead {
  readonly payKeyCommitments: readonly string[];
  readonly payKeyLinks: readonly string[];
  readonly payKeyWraps: readonly string[];
}

/**
 * Every chain epoch's pay key, oldest first, walked back through the chain's links from the newest, which this seat opens
 * from its own wrap; none when it opens no wrap of the newest.
 * @throws PayKeyNotOnTheChain when the chain's epochs and links do not lead back
 */
export async function payKeysFromOwnWrap(
  read: PayKeyChainRead,
  open: OwnPayKeyOpener,
  links: PayKeyLinks
): Promise<readonly Hex[]> {
  const newest = read.payKeyCommitments.length - 1;
  if (newest < 0) return [];
  const key = await ownPayKeyIn(read.payKeyWraps, read.payKeyCommitments[newest]!, open, links.payKeyCommitmentOf);
  if (key === null) return [];
  const fields = { payKeyEpochs: payKeyEpochsRead(read.payKeyCommitments, read.payKeyLinks) };
  return payKeysWalkedBack(fields, links, { epoch: newest, key });
}

/** This seat's own wraps among the seats read off the chain, or none when the leaf is not seated. */
export const ownWrapsIn = (read: PayKeyWrapsRead, leaf: Hex): readonly Hex[] =>
  read.seats.find((s) => s.leaf === leaf)?.wraps ?? [];

/**
 * Each seated leaf that published a sealing key the seal can use and holds no wrap of `newest`, with that key.
 * The seal is fixed by its key, place and recipient, so a wrap of the newest key is known by its bytes alone.
 * @param made each seat's wrap of `newest` already made, by leaf and sealing key; filled with every wrap made here.
 */
export function seatsOwedThePayKey(
  read: PayKeyWrapsRead,
  account: Hex,
  newest: NewestPayKey,
  made = new Map<string, Hex>()
): { readonly leaf: Hex; readonly sealed: Hex }[] {
  return read.seats.flatMap(({ leaf, sealingKey, wraps }) => {
    const key = publishedSealingKeyFrom(sealingKey);
    if (key === null) return [];
    const at = `${leaf}:${sealingKey}`;
    const sealed = made.get(at) ?? toHex(sealPayKeyTo({ account, seat: leaf, key: newest.key, sealingKey: key }));
    made.set(at, sealed);
    return wraps.includes(sealed) ? [] : [{ leaf, sealed }];
  });
}

/**
 * The seats named in `copies` whose copy is not `key` sealed to their sealing key on the chain, as every device seals it;
 * a seat with no sealing key published cannot be checked and is not named.
 */
export const copiesNotSealedIn = (
  copies: readonly { readonly seat: string; readonly sealed: string }[],
  read: Pick<PayKeyWrapsRead, 'seats'>,
  account: Hex,
  key: Hex
): string[] =>
  copies.flatMap(({ seat, sealed }) => {
    const sealingKey = publishedSealingKeyFrom(read.seats.find((x) => x.leaf === seat)?.sealingKey);
    if (sealingKey === null) return [];
    return toHex(sealPayKeyTo({ account, seat: seat as Hex, key, sealingKey })) === sealed.toLowerCase() ? [] : [seat];
  });
