/** One record of a wallet, of the browser or of a page: how it is named, sealed, read back and written. */
import { keysUnder, type Step, StorageError } from './database.js';
import type { Kind } from './kinds.js';
import { openRow, type RecordsKey, sealedName, sealRow } from './seal-row.js';
import { isFields, isNewer, newerRow } from './wallet-row.js';

export const WALLETS = 'wallets';
export const RECORDS = 'records';
/** The index over the day a row ends. */
export const BY_UNTIL = 'until';

/** The id of the rows that belong to the browser and to no wallet. */
export const OF_THE_BROWSER = '';
/** The id a page that has no wallet keeps its own rows under. */
export const OF_THE_PAGE = 'page';

declare const storedBrand: unique symbol;
/** The name a found row is kept under. A sealed kind's says nothing of what it was made from, and is the same everywhere. */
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

const keyFor = (owner: Owner, kind: Kind): RecordsKey => {
  if (owner.key === null)
    throw new StorageError('unopenable', `Open the wallet first: its ${kind.name} are sealed until then.`);
  return owner.key;
};

const asStored = (parts: readonly string[]): StoredName =>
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

/** Whether a change of `name` was among the rows it read, so nothing is written over unseen. */
export function wasRead(owner: Owner, names: readonly Named[], name: Named): boolean {
  const parts = storedName(owner, name);
  return names.some((read) => {
    if (read.kind !== name.kind) return false;
    const seen = storedName(owner, read);
    if (!('under' in read) && ('under' in name || seen.length !== parts.length)) return false;
    return seen.length <= parts.length && seen.every((part, i) => part === parts[i]);
  });
}

/**
 * Puts a row that arrives, by its kind's own rule where one is here already. A row here that a newer version wrote stays; one
 * that does not open is replaced.
 */
export function meetRow<T>(step: Step<T>, owner: Owner, coming: RowToKeep, then: () => void): void {
  const { kind } = coming;
  findRows(step, owner, [coming], ([found]) => {
    const here = found?.[0];
    if (here === undefined || ('why' in here && here.why.code !== 'newer')) writeRow(step, owner, coming);
    else if (here.whole && kind.meet !== undefined) {
      const until = Math.max(wholeDay(coming.until) ?? 0, here.until ?? 0);
      const value = kind.meet(here.value, coming.value);
      writeRow(step, owner, { ...coming, value, until: until === 0 ? null : until });
    }
    then();
  });
}

/** Every row of one id, whatever its kind. */
export const allOf = (id: string): IDBKeyRange => keysUnder([id]);
