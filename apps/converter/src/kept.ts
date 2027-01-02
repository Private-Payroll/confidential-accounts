/** What this page keeps of its payments, in one database of its own, so that no payment is ever asked for twice. */
import { NETWORK } from 'midnight-identity/network';
import { keysUnder, openDatabase, runTransaction, StorageError, withinLimit } from 'midnight-identity/store';
import type { ConverterRequest, KeptRequest, RequestDatabase } from 'native-token-converter';
import { HEX64 } from 'vaults-core/core/crypto.js';

import type { Conversion, WalletName, Way } from './wallets/wallet.js';

const DATABASE = { name: 'token-converter', version: 1 } as const;
const PAYMENTS = 'payments';
/** A write counts only once it would survive a crash. */
const DURABLE = { durability: 'strict' } as const;

/** Where a payment is kept: by wallet, direction and public token. At most one payment in each place is unfinished. */
export type Place = Pick<Conversion, 'wallet' | 'way' | 'token'>;

/** Kept for Lace alone: the request the converter's library made, and the id it gave each try. */
interface OfLace {
  readonly request: ConverterRequest;
  readonly txIds: readonly string[];
  /** When a try was last saved, in milliseconds since the epoch. */
  readonly triedAt: number | null;
}

/** One payment as it is kept. With our wallet there is no address in it, and that it is here means it was asked for. */
interface Row {
  readonly amount: string;
  readonly startedAt: number;
  readonly over: boolean;
  readonly lace?: OfLace;
}

/**
 * What is kept cannot be read as a payment. It stops new payments of that token, and is never treated as if nothing
 * were kept.
 */
export class RecordNotRead extends Error {
  override readonly name = 'RecordNotRead';

  constructor(options?: ErrorOptions) {
    super('a payment kept in this browser cannot be read', options);
  }
}

/** Another payment of this token, this way, in this wallet, is not known to be over. */
export class AnotherUnfinished extends Error {
  override readonly name = 'AnotherUnfinished';

  constructor() {
    super('another payment of this token is unfinished in this browser');
  }
}

type Fields = Readonly<Record<string, unknown>>;
const isObject = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isMoment = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const AMOUNT = /^[1-9][0-9]{0,38}$/u;
/** The converter's own word for each way: the circuit it calls, and the kind of its request. */
export const KIND = { in: 'wrap', back: 'redeem' } as const satisfies Record<Way, ConverterRequest['kind']>;

/**
 * Whether a kept request matches the key and the row it is under. The library checks the rest of it when it sends it.
 */
const isRequestOf = (value: unknown, { way, token, id }: Kept, amount: unknown): value is ConverterRequest =>
  isObject(value) &&
  value['kind'] === KIND[way] &&
  value['networkId'] === NETWORK &&
  value['token'] === token &&
  value['nonce'] === id &&
  value['amount'] === amount &&
  typeof value['converter'] === 'string' &&
  typeof value['to'] === 'string';

const isOfLace = (value: unknown, kept: Kept, amount: unknown): value is OfLace =>
  isObject(value) &&
  isRequestOf(value['request'], kept, amount) &&
  Array.isArray(value['txIds']) &&
  value['txIds'].every((each) => typeof each === 'string') &&
  (value['triedAt'] === null ? value['txIds'].length === 0 : isMoment(value['triedAt']));

const isRow = (value: unknown, kept: Kept): value is Row =>
  isObject(value) &&
  AMOUNT.test(String(value['amount'])) &&
  isMoment(value['startedAt']) &&
  typeof value['over'] === 'boolean' &&
  (kept.wallet === 'lace' ? isOfLace(value['lace'], kept, value['amount']) : !('lace' in value));

/** What the key says. For a payment whose row cannot be read, this is all that is known. */
type Kept = Place & Pick<Conversion, 'id'>;

const isWallet = (value: unknown): value is WalletName => value === 'ours' || value === 'lace';
const isWay = (value: unknown): value is Way => value === 'in' || value === 'back';

const keyOf = ({ wallet, way, token, id }: Kept): IDBValidKey[] => [NETWORK, wallet, way, token, id];
const placeKey = ({ wallet, way, token }: Place): IDBValidKey[] => [NETWORK, wallet, way, token];

/** @throws RecordNotRead for a key this page never writes: which token it stops cannot be told */
function keptAt(key: IDBValidKey): Kept {
  const [, wallet, way, token, id, ...more] = Array.isArray(key) ? key : [];
  if (!isWallet(wallet) || !isWay(way) || typeof token !== 'string' || typeof id !== 'string' || more.length > 0)
    throw new RecordNotRead();
  if (!HEX64.test(token) || !HEX64.test(id)) throw new RecordNotRead();
  return { wallet, way, token, id };
}

type Found = readonly { readonly kept: Kept; readonly row: Row | null }[];

/** Joins the keys and values that one transaction read. `row` is null where a row cannot be read. */
const found = (keys: readonly IDBValidKey[], values: readonly unknown[]): Found =>
  keys.map((key, at) => {
    const kept = keptAt(key);
    const value = values[at];
    return { kept, row: isRow(value, kept) ? value : null };
  });

async function withDatabase<T>(act: (db: IDBDatabase) => Promise<T>): Promise<T> {
  const opening = openDatabase(() => indexedDB, {
    ...DATABASE,
    upgrade: (db) => void db.createObjectStore(PAYMENTS)
  });
  /* If the database opens only after nobody waits for it, it is closed, so that it does not hold up another tab. */
  let isWaitedFor = true;
  void opening.then(
    (db) => {
      if (!isWaitedFor) db.close();
    },
    () => {
      /* Whoever still waits is told of it below. */
    }
  );
  const db = await withinLimit(opening).catch((cause: unknown) => {
    isWaitedFor = false;
    throw cause;
  });
  try {
    return await act(db);
  } finally {
    db.close();
  }
}

/** Reads every payment under `parts` as it is now. */
const read = (parts: readonly IDBValidKey[]): Promise<Found> =>
  withDatabase((db) =>
    runTransaction<Found>(db, [PAYMENTS], 'readonly', {}, (step) => {
      const payments = step.store(PAYMENTS);
      step.read(payments.getAllKeys(keysUnder(parts)), (keys) => {
        step.read(payments.getAll(keysUnder(parts)), (values: unknown[]) => {
          step.done(found(keys, values));
        });
      });
    })
  );

/**
 * Gives `make` the row as it is now and writes what it returns, in one transaction. If anything throws, nothing is
 * written. A new row is written only when no other payment in its place is unfinished or unreadable.
 */
const change = (kept: Kept, make: (row: Row | undefined) => Row): Promise<void> =>
  withDatabase((db) =>
    runTransaction<void>(db, [PAYMENTS], 'readwrite', DURABLE, (step) => {
      const payments = step.store(PAYMENTS);
      step.read(payments.getAllKeys(keysUnder(placeKey(kept))), (keys) => {
        step.read(payments.getAll(keysUnder(placeKey(kept))), (values: unknown[]) => {
          const there = found(keys, values);
          const its = there.find((each) => each.kept.id === kept.id);
          if (its?.row === null) throw new RecordNotRead();
          const made = make(its?.row);
          if (its === undefined) {
            if (there.some(({ row }) => row === null)) throw new RecordNotRead();
            if (there.some(({ row }) => row?.over === false)) throw new AnotherUnfinished();
          }
          step.read(payments.put(made, keyOf(kept)), () => step.done(undefined));
        });
      });
    })
  );

const conversionOf = (kept: Kept, { amount, startedAt }: Row): Conversion => ({
  ...kept,
  amount: BigInt(amount),
  startedAt
});

/**
 * All that is kept for this network: the unfinished payments, newest first; the places of those that cannot be read;
 * and every token ever converted here.
 */
export interface AllKept {
  readonly unfinished: readonly Conversion[];
  readonly notRead: readonly Place[];
  readonly converted: readonly string[];
}

/** @throws RecordNotRead or a StorageError where what is kept cannot be told at all */
export async function allKept(): Promise<AllKept> {
  const all = await read([NETWORK]);
  return {
    unfinished: all
      .flatMap(({ kept, row }) => (row === null || row.over ? [] : [conversionOf(kept, row)]))
      .sort((a, b) => b.startedAt - a.startedAt),
    notRead: all.flatMap(({ kept: { wallet, way, token }, row }) => (row === null ? [{ wallet, way, token }] : [])),
    converted: [...new Set(all.map(({ kept }) => kept.token))]
  };
}

/** Keeps a new payment with our wallet, before anything opens. @throws as `change` does, and for a number used before */
export const keepAsked = ({ amount, startedAt, ...kept }: Conversion): Promise<void> =>
  change(kept, (row) => {
    if (row !== undefined) throw new AnotherUnfinished();
    return { amount: String(amount), startedAt, over: false };
  });

/** Marks a payment as over: known to have ended, or given up by the person. One that is not there stays not there. */
export const keepOver = (kept: Conversion): Promise<void> =>
  change(kept, (row) => {
    if (row === undefined) throw new RecordNotRead();
    return { ...row, over: true };
  });

const entryOf = (row: Row | null): KeptRequest => {
  if (row?.lace === undefined) throw new RecordNotRead();
  return { request: row.lace.request, txIds: row.lace.txIds, closed: row.over };
};

/** When a try of this request was last saved, or null where none is. @throws RecordNotRead where that cannot be told */
export async function lastTried(place: Place, id: string): Promise<number | null> {
  const its = (await read(placeKey(place))).find(({ kept }) => kept.id === id);
  if (its?.row?.lace === undefined) throw new RecordNotRead();
  return its.row.lace.triedAt;
}

/** The database the converter library's `OpenRequests` keeps Lace's requests of one token and one way in. */
export const requestsAt = (place: Place, now: () => number = Date.now): RequestDatabase => ({
  get: async (nonce) => {
    const its = (await read(placeKey(place))).find(({ kept }) => kept.id === nonce);
    return its === undefined ? undefined : entryOf(its.row);
  },
  all: async () => (await read(placeKey(place))).map(({ row }) => entryOf(row)),
  update: (nonce, make) =>
    change({ ...place, id: nonce }, (row) => {
      const { request, txIds, closed } = make(row === undefined ? undefined : entryOf(row));
      const triedAt = txIds.length > (row?.lace?.txIds.length ?? 0) ? now() : (row?.lace?.triedAt ?? null);
      return {
        amount: request.amount,
        startedAt: row?.startedAt ?? now(),
        over: closed,
        lace: { request, txIds: [...txIds], triedAt: txIds.length === 0 ? null : triedAt }
      };
    })
});

/** Asks the browser not to delete this data when space runs low. If it says no, the data is kept as before. */
export const askToBeKept = async (): Promise<void> => {
  try {
    await navigator.storage.persist();
  } catch {
    /* A browser that cannot be asked keeps things as it always did. */
  }
};

/**
 * Whether a payment could not be kept because this browser's record cannot be read, rather than because a write failed.
 */
export const isNotRead = (cause: unknown): boolean =>
  cause instanceof RecordNotRead || (cause instanceof StorageError && cause.code === 'newer');
