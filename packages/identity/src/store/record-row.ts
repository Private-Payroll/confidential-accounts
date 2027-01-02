/** One record of a wallet, of the browser or of a page: how it is named, sealed, read back and written. */
import { sameBytes } from '../passkey/bytes.js';
import { isFields, isObject } from '../value-checks.js';
import { keysUnder, type Step, StorageError } from './database.js';
import type { Kind } from './kinds.js';
import { isBytes, openRow, type RecordsKey, sealedName, sealRow } from './seal-row.js';
import { isNewer, newerRow } from './wallet-row.js';

export const WALLETS = 'wallets';
export const RECORDS = 'records';
/** The index over the day a row ends. */
export const BY_UNTIL = 'until';

/** The id of the rows that belong to the browser and to no wallet. */
export const OF_THE_BROWSER = '';
/** The id a page that has no wallet keeps its own rows under. */
export const OF_THE_PAGE = 'page';

declare const storedBrand: unique symbol;
/**
 * The name a found row is kept under. For a sealed kind it says nothing of what it was made from, and it is the same in
 * every browser.
 */
export type StoredName = readonly string[] & { readonly [storedBrand]: true };
type Parts = readonly string[] & { readonly [storedBrand]?: never };

/**
 * One row: its kind and what tells it from the others of its kind, or the name a found row had; a kind with one row needs
 * no `sub`.
 */
export type RowName =
  | { readonly kind: Kind; readonly sub?: Parts; readonly stored?: never }
  | { readonly kind: Kind; readonly stored: StoredName; readonly sub?: never };
/** Every row of a kind whose `sub` begins with these parts; none of them for the whole kind. */
export interface RowsUnder {
  readonly kind: Kind;
  readonly under: Parts;
}
/** One row, or all rows that begin alike. */
export type Named = RowName | RowsUnder;

/** A row to keep. A kind kept until its day at a forget must say `until`, in ms: it is rounded up to a whole day. */
export type RowToKeep = RowName & {
  readonly value: unknown;
  readonly until?: number | null;
};

/** A row as it was found. One that cannot be read says why, and is never the same as none. */
export type FoundRow =
  | { readonly whole: true; readonly sub: StoredName; readonly value: unknown; readonly until: number | null }
  | { readonly whole: false; readonly sub: StoredName; readonly why: StorageError; readonly until: number | null };

/** Whose rows, and the key of that wallet where it is open. */
export interface Owner {
  readonly id: string;
  readonly key: RecordsKey | null;
}

const DAY_MS = 86_400_000;
/** One day past the last time a thing can happen: how long what is kept of it still counts. */
export const aDayPast = (ms: number): number => ms + DAY_MS;
/**
 * The reverse of `aDayPast`: the last time a thing can happen, worked out from the day its record counts until. It may
 * be up to a day later than the real one.
 */
export const aDayBefore = (ms: number): number => ms - DAY_MS;

const keyFor = (owner: Owner, kind: Kind): RecordsKey => {
  if (owner.key === null)
    throw new StorageError('unopenable', `Open the wallet first: its ${kind.name} are sealed until then.`);
  return owner.key;
};

/** Parts as the name of a row, for one that was found under them, here or in the browser it comes from. */
export const asStored = (parts: readonly string[]): StoredName =>
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the brand exists only in the types, and this is where it is given
  parts as StoredName;

/** The name a row, or all rows that begin alike, is kept under. */
function storedName(owner: Owner, named: Named): StoredName {
  if ('stored' in named && named.stored !== undefined) return named.stored;
  const parts = 'under' in named ? named.under : (named.sub ?? []);
  const { kind } = named;
  return asStored(kind.kept === 'sealed' ? sealedName(keyFor(owner, kind), kind.name, parts) : parts);
}

/** Everything of the row that is outside its seal. */
const boundOf = (id: string, kind: Kind, sub: readonly string[], v: number, until: number | null): string =>
  JSON.stringify([RECORDS, id, kind.name, sub, v, until]);

/** Where the named rows are: one key, or the range of all that begin alike. */
function placeOf(owner: Owner, named: Named): IDBKeyRange {
  const sub = storedName(owner, named);
  const key = [owner.id, named.kind.name, [...sub]];
  return 'under' in named
    ? IDBKeyRange.bound(key, [owner.id, named.kind.name, [...sub, []]], false, true)
    : IDBKeyRange.only(key);
}

/** Reads a range of a store and hands over each key with its row. */
export function readAll<T>(
  { store, read }: Step<T>,
  name: string,
  range: IDBKeyRange | undefined,
  use: (rows: readonly (readonly [key: unknown, row: unknown])[]) => void
): void {
  read(store(name).getAllKeys(range), (keys) => {
    read(store(name).getAll(range), (rows: readonly unknown[]) => {
      use(keys.map((key, i) => [key, rows[i]]));
    });
  });
}

const subIn = (key: unknown): StoredName => {
  const sub: unknown = Array.isArray(key) ? key[2] : undefined;
  return asStored(Array.isArray(sub) ? sub.filter((part) => typeof part === 'string') : []);
};

const isVersion = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 1;

function foundRow(owner: Owner, kind: Kind, key: unknown, row: unknown): FoundRow {
  const sub = Object.freeze(subIn(key));
  const until = isFields(row) && typeof row.until === 'number' ? row.until : null;
  try {
    if (isNewer(row, kind.version)) throw newerRow();
    if (!isFields(row) || !isVersion(row.v) || !('value' in row))
      throw new StorageError('damaged', `A record of ${kind.name} kept in this browser cannot be read.`);
    const value =
      kind.kept === 'sealed'
        ? openRow(keyFor(owner, kind), boundOf(owner.id, kind, sub, row.v, until), row.value)
        : row.value;
    return Object.freeze({ whole: true, sub, value, until });
  } catch (why) {
    if (why instanceof StorageError) return Object.freeze({ whole: false, sub, why, until });
    throw why;
  }
}

/** Reads what each name names, in the order of the names. */
export function findRows<T>(
  step: Step<T>,
  owner: Owner,
  names: readonly Named[],
  use: (found: readonly (readonly FoundRow[])[]) => void
): void {
  const found: (readonly FoundRow[])[] = [];
  const next = (i: number): void => {
    const named = names[i];
    if (named === undefined) {
      use(found);
      return;
    }
    readAll(step, RECORDS, placeOf(owner, named), (rows) => {
      found.push(Object.freeze(rows.map(([key, row]) => foundRow(owner, named.kind, key, row))));
      next(i + 1);
    });
  };
  next(0);
}

/** @throws StorageError `newer` when any of the rows was written by a later version. */
export function refuseNewer(rows: readonly FoundRow[]): void {
  for (const row of rows) if ('why' in row && row.why.code === 'newer') throw row.why;
}

const wholeDay = (until: number | null | undefined): number | null =>
  until == null ? null : Math.ceil(until / DAY_MS) * DAY_MS;

/** Writes one row, in the place of any that is there. */
export function writeRow<T>({ store }: Step<T>, owner: Owner, row: RowToKeep): void {
  const { kind, value } = row;
  const until = wholeDay(row.until);
  if (kind.atForget === 'until-its-day' && until === null)
    throw new TypeError(`a row of ${kind.name} says until when it is kept`);
  // A day on any other row would let the clearing after a forget take what is to stay.
  if (kind.atForget !== 'until-its-day' && until !== null)
    throw new TypeError(`a row of ${kind.name} is not kept until a day`);
  const sub = storedName(owner, row);
  const kept =
    kind.kept === 'sealed'
      ? sealRow(keyFor(owner, kind), boundOf(owner.id, kind, sub, kind.version, until), value)
      : value;
  store(RECORDS).put({ v: kind.version, value: kept, ...(until === null ? {} : { until }) }, [
    owner.id,
    kind.name,
    [...sub]
  ]);
}

/** Removes the named rows. */
export function dropRows<T>({ store }: Step<T>, owner: Owner, named: Named): void {
  store(RECORDS).delete(placeOf(owner, named));
}

/** Whether a change read `name` before writing it, so that nothing is written over unseen. */
export function wasRead(owner: Owner, names: readonly Named[], name: Named): boolean {
  const parts = storedName(owner, name);
  return names.some((read) => {
    if (read.kind !== name.kind) return false;
    const seen = storedName(owner, read);
    if (!('under' in read) && ('under' in name || seen.length !== parts.length)) return false;
    return seen.length <= parts.length && seen.every((part, i) => part === parts[i]);
  });
}

/** Whether two values as rows keep them are the same, bytes by their content. */
function isSame(a: unknown, b: unknown): boolean {
  if (isBytes(a) || isBytes(b)) return isBytes(a) && isBytes(b) && sameBytes(a, b);
  if (!isObject(a) || !isObject(b)) return Object.is(a, b);
  const [ours, theirs] = [Object.entries(a), new Map(Object.entries(b))];
  return (
    ours.length === theirs.size && ours.every(([name, value]) => theirs.has(name) && isSame(value, theirs.get(name)))
  );
}

/**
 * What became of a row that arrived: there was none here (`new`), it was `joined` to the one here, it added nothing
 * (`stayed`), or it `differs` and the one here was kept.
 */
export type Met = 'new' | 'joined' | 'stayed' | 'differs';

interface Written {
  readonly value: unknown;
  readonly until: number | null;
}

/**
 * What to write for a row that arrives. If one is here already, its kind's own rule decides. A row that a newer version
 * wrote stays, and one that does not open is replaced.
 */
function met({ kind, value, until = null }: RowToKeep, here: FoundRow | undefined): { met: Met; write?: Written } {
  if (here === undefined || ('why' in here && here.why.code !== 'newer'))
    return { met: 'new', write: { value, until } };
  if (!here.whole) return { met: 'differs' };
  if (kind.meet === undefined) return { met: isSame(here.value, value) ? 'stayed' : 'differs' };
  const both = kind.meet(here.value, value);
  if (both === here.value) return { met: 'stayed' };
  const later = Math.max(wholeDay(until) ?? 0, here.until ?? 0);
  return { met: 'joined', write: { value: both, until: later === 0 ? null : later } };
}

/**
 * Puts rows where each is to be kept, and tells how each met what was here. What is here is read once for each kind, so that
 * thousands of rows are kept within the limit of one transaction.
 */
export function meetAll<T>(
  step: Step<T>,
  owner: Owner,
  rows: readonly RowToKeep[],
  then: (met: readonly Met[]) => void
): void {
  const kinds = [...new Set(rows.map(({ kind }) => kind))];
  const nameOf = (kind: Kind, sub: readonly string[]): string => JSON.stringify([kind.name, sub]);
  findRows(
    step,
    owner,
    kinds.map((kind) => ({ kind, under: [] })),
    (found) => {
      const here = new Map(
        kinds.flatMap((kind, i) => (found[i] ?? []).map((row) => [nameOf(kind, row.sub), row] as const))
      );
      const all = rows.map((row) => {
        const sub = storedName(owner, row);
        const name = nameOf(row.kind, sub);
        const { met: how, write } = met(row, here.get(name));
        if (write !== undefined) {
          writeRow(step, owner, { kind: row.kind, stored: sub, ...write });
          here.set(name, { whole: true, sub, ...write });
        }
        return how;
      });
      then(all);
    }
  );
}

/** Every row of one id, whatever its kind. */
export const allOf = (id: string): IDBKeyRange => keysUnder([id]);
