/** One account's wallet as this browser keeps it between openings: one sealed row, read whole or not at all. A cache only. */
import { type CacheOfOne, isFields, type SavedStateKey } from 'midnight-identity/store';

import { NETWORK } from '../config.js';
import { nameOf } from '../lib/failure-text.js';
import type { PublicKeys } from './public-address.js';
import type { WalletPart } from './wallet-parts.js';

/** The row's shape. A row of any other is not read. */
const VERSION = 1;

/** Where one account's row is kept, and the one key that opens it. */
export interface SavedPlace {
  readonly cache: CacheOfOne;
  readonly key: SavedStateKey;
  readonly account: number;
}

/** What the library writes of a wallet, each its own text. */
export interface WalletTexts {
  readonly shielded: string;
  readonly unshielded: string;
  /** Null when the DUST is to be read from nothing beside the rest. */
  readonly dust: string | null;
  /** The library's records of the sends on their way. */
  readonly records: string;
  readonly history: string;
}

/** When each part was last known to hold all the chain had for it, epoch ms; null when never. */
export type HeardAt = Readonly<Record<WalletPart, number | null>>;

/** A wallet's texts, and which chain they were read from and when. */
export interface SavedWallet extends WalletTexts {
  /** The hash of that chain's first block. */
  readonly chain: string;
  readonly asOf: HeardAt;
}

const isText = (x: unknown): x is string => typeof x === 'string';

const isTime = (x: unknown): x is number | null => x === null || typeof x === 'number';

const heardIn = (x: unknown): HeardAt | null => {
  if (!isFields(x)) return null;
  const { shielded, unshielded, dust } = x;
  return isTime(shielded) && isTime(unshielded) && isTime(dust) ? { shielded, unshielded, dust } : null;
};

const savedWalletIn = (row: unknown): SavedWallet | null => {
  if (!isFields(row) || row.v !== VERSION || row.network !== NETWORK) return null;
  const { chain, shielded, unshielded, dust, records, history } = row;
  const asOf = heardIn(row.asOf);
  if (!isText(chain) || !isText(shielded) || !isText(unshielded) || !isText(records) || !isText(history)) return null;
  if (asOf === null) return null;
  if (dust === null) return { chain, asOf, shielded, unshielded, dust: null, records, history };
  return isText(dust) ? { chain, asOf, shielded, unshielded, dust, records, history } : null;
};

/**
 * Whether a part's text was written from these keys on this network. It must be checked here, because the library
 * restores another wallet's text just as readily.
 */
const isOf = (text: string, field: string, name: string, key: string): boolean => {
  const said: unknown = JSON.parse(text);
  if (!isFields(said) || said.networkId !== NETWORK) return false;
  const keys = said[field];
  return isFields(keys) && keys[name] === key;
};

const isOfThisWallet = ({ shielded, unshielded, dust }: SavedWallet, keys: PublicKeys): boolean =>
  isOf(shielded, 'publicKeys', 'coinPublicKey', keys.shielded) &&
  isOf(unshielded, 'publicKey', 'addressHex', keys.unshielded) &&
  (dust === null || isOf(dust, 'publicKey', 'publicKey', keys.dust));

/** Says in the console what is read from the chain again, and why. */
export const letGoOf = (what: string, why: string): void =>
  console.warn(`${what} was let go of and is read from the chain again: ${why}.`);

/** Deletes the saved wallet. */
export const dropSaved = (place: SavedPlace): Promise<void> => place.cache.dropState(String(place.account));

/** Why a row may not be opened as this account's wallet, or the wallet it holds. */
function openedAs(row: unknown, keys: PublicKeys, chain: string | null): SavedWallet | string {
  const saved = savedWalletIn(row);
  if (saved === null) return 'it was not written by this version of the wallet on this network';
  if (chain !== null && saved.chain !== chain) return 'the chain it was read from is gone';
  try {
    return isOfThisWallet(saved, keys) ? saved : 'it is of another wallet';
  } catch (cause) {
    return nameOf(cause);
  }
}

/**
 * The saved wallet of one account, or null when there is none. One that may not be opened is deleted, and answered as such.
 *
 * @param keys The account's public keys, which the saved wallet must have been written with.
 * @param chain The hash of the chain's first block, or null when it could not be read: the row is then used unchecked.
 */
export async function readSaved(
  place: SavedPlace,
  keys: PublicKeys,
  chain: string | null
): Promise<SavedWallet | 'dropped' | null> {
  const row = await place.cache.savedState(place.key, String(place.account));
  if (row === undefined) return null;
  const saved = openedAs(row, keys, chain);
  if (typeof saved !== 'string') return saved;
  letGoOf('A saved wallet', saved);
  await dropSaved(place);
  return 'dropped';
}

const rowOf = (saved: SavedWallet) => ({ v: VERSION, network: NETWORK, ...saved });

/** Keeps a wallet in the place of the one kept before, and answers whether it was kept: a write that fails changes nothing. */
export const writeSaved = (place: SavedPlace, saved: SavedWallet): Promise<boolean> =>
  place.cache.saveState(place.key, String(place.account), rowOf(saved));

/** Empties the DUST of the saved wallet, which is then read from nothing while the rest goes on. */
export const dropSavedDust = (place: SavedPlace): Promise<void> =>
  place.cache.changeState(place.key, String(place.account), (row) => {
    const saved = savedWalletIn(row);
    return saved === null ? undefined : rowOf({ ...saved, dust: null, asOf: { ...saved.asOf, dust: null } });
  });
