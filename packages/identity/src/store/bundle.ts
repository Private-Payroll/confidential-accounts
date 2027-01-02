/**
 * What leaves this browser with a wallet: its records, sent beside its root to another device or saved in a file. Each
 * kind of record says which of the two it may use.
 */
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';

import type { Secret } from '../keys/derivation.js';
import { fromBase64Url, toBase64Url } from '../passkey/bytes.js';
import { isFields, isRealNumber } from '../value-checks.js';
import type { Kind, Ride } from './kinds.js';
import { aDayBefore, asStored, type FoundRow, type Met, type RowToKeep } from './record-row.js';
import { isBytes, IV_BYTES, openBytes, sealBytes } from './seal-row.js';
import { savedFileKeyFrom, walletIdOf } from './wallet-row.js';
import type { WalletStore } from './wallet-store.js';

/** Raised only when older wallets must not read what is written: an older wallet refuses it as newer. */
const VERSION = 1;

/** Why a bundle was not taken. */
export type BundleRefusal =
  /** It is no file of a wallet's records. */
  | 'not-ours'
  /** Another wallet's records. */
  | 'another-wallet'
  /** Written by a newer version of the wallet. */
  | 'newer'
  /** Altered or cut short, or it holds what no wallet writes there. */
  | 'damaged';

/** A bundle that was refused, with nothing taken from it. Read `code`, never the message. */
export class BundleRefused extends Error {
  readonly code: BundleRefusal;
  /** The wallet it is of, where it is another's. */
  readonly walletId: string | null;
  constructor(code: BundleRefusal, { walletId, cause }: { walletId?: string; cause?: unknown } = {}) {
    super(`These records were not taken: ${code}. Nothing was changed.`, { cause });
    this.name = 'BundleRefused';
    this.code = code;
    this.walletId = walletId ?? null;
  }
}

/** Records made ready to leave, and how many were left out because they cannot be read here. */
export interface Bundle {
  readonly bytes: Uint8Array;
  readonly unread: number;
  /**
   * Every record that was looked at, whether or not it goes. A record that is not in this list was written afterwards.
   */
  readonly seen: readonly { readonly kind: string; readonly sub: FoundRow['sub'] }[];
}

/** What a bundle holds: when it was made, its rows, and how many did not come or are not known to this version. */
export interface Unpacked {
  readonly at: number;
  readonly rows: readonly RowToKeep[];
  readonly leftOut: number;
  /** The name of the one kind left behind for want of room, or null. */
  readonly without: string | null;
}

/** One record that came, by the name of its kind, and how it met what was here. */
export interface Taken {
  readonly kind: string;
  readonly value: unknown;
  readonly met: Met;
}

const goesBy = ({ leaves }: Kind, ride: Ride): boolean => leaves.by === ride || leaves.by === 'both';

const BYTES = '$bytes';

/**
 * A value as JSON can write it. Bytes go under a name of their own, and a field whose name begins with `$` gets another
 * `$`, so the two are never confused.
 */
function written(value: unknown): unknown {
  if (isBytes(value)) return { [BYTES]: toBase64Url(value) };
  if (Array.isArray(value)) return value.map(written);
  if (!isFields(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k.startsWith('$') ? `$${k}` : k, written(v)]));
}

function readBack(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(readBack);
  if (!isFields(value)) return value;
  if (typeof value[BYTES] === 'string') return fromBase64Url(value[BYTES]);
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k.startsWith('$') ? k.slice(1) : k, readBack(v)]));
}

async function passedThrough(bytes: Uint8Array, change: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const { body } = new Response(Uint8Array.from(bytes));
  if (body === null) throw new TypeError('no bytes to pass through');
  return new Uint8Array(await new Response(body.pipeThrough(change)).arrayBuffer());
}

/**
 * The records of an open wallet that go by this way.
 *
 * @param without a kind to leave behind for want of room, which the bundle then says.
 * @throws StorageError when they cannot be read, as those of a locked wallet cannot.
 */
export async function bundleOf(
  store: WalletStore,
  id: string,
  ride: Ride,
  { without, now = Date.now() }: { readonly without?: Kind; readonly now?: number } = {}
): Promise<Bundle> {
  const kinds = store.kinds.filter((kind) => goesBy(kind, ride) && kind !== without);
  const found = await store.of(id).read(kinds.map((kind) => ({ kind, under: [] })));
  let unread = 0;
  const rows = kinds.flatMap(({ name, version, leaves, isReadable = () => true }, i) =>
    (found[i] ?? []).flatMap((row) => {
      if (!row.whole || !isReadable(row.value)) {
        unread += 1;
        return [];
      }
      const goes = leaves.by !== 'never' && leaves.what !== undefined ? leaves.what(row.value) : row.value;
      if (goes === undefined) return [];
      const until = row.until === null ? {} : { until: row.until };
      return [{ kind: name, v: version, sub: row.sub, value: written(goes), ...until }];
    })
  );
  const text = utf8ToBytes(JSON.stringify({ at: now, unread, rows, ...(without && { without: without.name }) }));
  const packed = await passedThrough(text, new CompressionStream('deflate-raw'));
  const seen = kinds.flatMap(({ name }, i) => (found[i] ?? []).map(({ sub }) => ({ kind: name, sub })));
  return { bytes: concatBytes(Uint8Array.of(VERSION), packed), unread, seen };
}

/** One row as it is to be kept, or why it cannot be. */
function rowIn(row: unknown, ride: Ride, kinds: readonly Kind[]): RowToKeep | 'newer' | 'damaged' {
  if (!isFields(row) || typeof row.kind !== 'string' || typeof row.v !== 'number') return 'damaged';
  const kind = kinds.find(({ name }) => name === row.kind);
  if (kind === undefined || row.v > kind.version) return 'newer';
  const { sub, until } = row;
  const isNamed = Array.isArray(sub) && sub.every((part) => typeof part === 'string');
  const saysUntil = isRealNumber(until);
  if (!goesBy(kind, ride) || !isNamed || !('value' in row) || saysUntil !== (kind.atForget === 'until-its-day'))
    return 'damaged';
  if (kind.isReadable?.(row.value) === false) return 'damaged';
  return { kind, stored: asStored(sub), value: row.value, ...(saysUntil && { until }) };
}

/**
 * What a bundle holds. From a file, one row that has no place there refuses the whole of it; by pairing, where the wallet
 * matters more, such a row is left out and counted.
 *
 * @throws BundleRefused `newer` or `damaged`.
 */
export async function rowsIn(bytes: Uint8Array, ride: Ride, kinds: readonly Kind[]): Promise<Unpacked> {
  const version = bytes[0] ?? 0;
  if (version > VERSION) throw new BundleRefused('newer');
  let held: unknown;
  try {
    const text = await passedThrough(bytes.subarray(1), new DecompressionStream('deflate-raw'));
    held = readBack(JSON.parse(new TextDecoder().decode(text)));
  } catch (cause) {
    throw new BundleRefused('damaged', { cause });
  }
  if (version !== VERSION || !isFields(held) || typeof held.at !== 'number' || !Array.isArray(held.rows))
    throw new BundleRefused('damaged');
  const rows: RowToKeep[] = [];
  let leftOut = typeof held.unread === 'number' ? held.unread : 0;
  for (const row of held.rows) {
    const read = rowIn(row, ride, kinds);
    if (typeof read !== 'string') rows.push(read);
    else if (ride === 'file') throw new BundleRefused(read);
    else leftOut += 1;
  }
  return { at: held.at, rows, leftOut, without: typeof held.without === 'string' ? held.without : null };
}

/** What a file of records calls itself, in its first line and in its name. */
export const RECORDS_FILE = 'midnight-wallet-records';
const NEWLINE = 10;
/** The line a file begins with: what it is and whose, so that a file of another wallet is told from a damaged one. */
const headOf = (id: string): string => `${RECORDS_FILE} ${VERSION} ${id}\n`;
const HEAD = new RegExp(`^${RECORDS_FILE} (\\d+) (.*)\\n$`, 'u');

/**
 * A file of an open wallet's records, sealed under a key made from its root. The file opens no wallet, and only this
 * wallet opens the file.
 * @throws StorageError when the records cannot be read.
 */
export async function recordsFileOf(store: WalletStore, root: Secret): Promise<Omit<Bundle, 'seen'>> {
  const id = walletIdOf(root);
  const { bytes, unread } = await bundleOf(store, id, 'file');
  const head = headOf(id);
  const { iv, body } = sealBytes(savedFileKeyFrom(root), head, bytes);
  return { bytes: concatBytes(utf8ToBytes(head), iv, body), unread };
}

/** @throws BundleRefused */
function openedFile(file: Uint8Array, root: Secret): Uint8Array {
  const id = walletIdOf(root);
  const start = file.indexOf(NEWLINE) + 1;
  const head = new TextDecoder().decode(file.subarray(0, start));
  const [, version, whose] = HEAD.exec(head) ?? [];
  if (version === undefined || whose === undefined) throw new BundleRefused('not-ours');
  if (Number(version) > VERSION) throw new BundleRefused('newer');
  if (whose !== id) throw new BundleRefused('another-wallet', { walletId: whose });
  const sealed = { iv: file.slice(start, start + IV_BYTES), body: file.slice(start + IV_BYTES) };
  try {
    return openBytes(savedFileKeyFrom(root), head, sealed);
  } catch (cause) {
    throw new BundleRefused('damaged', { cause });
  }
}

/**
 * Takes the records of a file into its own open wallet, all or none: what is here is never undone by it.
 *
 * @throws BundleRefused, or StorageError when they cannot be kept, with nothing changed by either.
 */
export async function takeIn(
  store: WalletStore,
  root: Secret,
  file: Uint8Array
): Promise<{ readonly at: number; readonly taken: readonly Taken[]; readonly leftOut: number }> {
  const { at, rows, leftOut } = await rowsIn(openedFile(file, root), 'file', store.kinds);
  const met = await store.takeRows(walletIdOf(root), rows);
  const taken = rows.flatMap(({ kind, value }, i) => {
    const how = met[i];
    return how === undefined ? [] : [{ kind: kind.name, value, met: how }];
  });
  return { at, taken, leftOut };
}

/** Records of one kind that another device will not have. */
export interface Behind {
  readonly kind: string;
  readonly count: number;
  /** Whether a file of the wallet's records brings them there. */
  readonly inAFile: boolean;
  /** The last day on which one of them still counts, or null where they carry no day. */
  readonly until: number | null;
}

/**
 * What stays in this browser when the wallet goes to another device by pairing. A kind with nothing in it is left out.
 * @throws StorageError when they cannot be read.
 */
export async function staysBehind(store: WalletStore, id: string, now = Date.now()): Promise<readonly Behind[]> {
  const kinds = store.kinds.filter(({ leaves }) => leaves.by === 'file' || (leaves.by === 'never' && leaves.isMissed));
  const found = await store.of(id).read(kinds.map((kind) => ({ kind, under: [] })));
  return kinds.flatMap(({ name, leaves }, i) => {
    const days = (found[i] ?? []).map(({ until }) => (until === null ? null : aDayBefore(until)));
    const alive = days.filter((day) => day === null || day > now);
    if (alive.length === 0) return [];
    const dated = alive.filter((day) => day !== null);
    const until = dated.length === 0 ? null : Math.max(...dated);
    return [{ kind: name, count: alive.length, inAFile: leaves.by === 'file', until }];
  });
}
