/** What the browser may lose without harm: saved states, and the caches a product names. Nothing here refuses a caller. */
import { keysUnder, openDatabase, runTransaction, type Step, withinLimit } from './database.js';
import { openRow, type SavedStateKey, sealRow } from './seal-row.js';

const NAME = 'midnight-wallet-cache';
const CHECKPOINTS = 'checkpoints';

/** One cache store as one wallet's code sees it: only that wallet's rows. */
export interface CacheRows {
  get(key: string): IDBRequest<unknown>;
  put(value: unknown, key: string): void;
  delete(key: string): void;
}

/** What a step over the cache is handed. */
export interface CacheStep<T> extends Pick<Step<T>, 'read' | 'done'> {
  rows(store: string): CacheRows;
}

/** One wallet's part of the cache. */
export interface CacheOfOne {
  /**
   * One transaction over the named stores. Every answer is a cache's: `undefined` when it could not be read or kept,
   * which is reported to the console.
   */
  step<T>(
    stores: readonly string[],
    mode: IDBTransactionMode,
    act: (step: CacheStep<T>) => void
  ): Promise<T | undefined>;
  /** Keeps a saved state, sealed under the one key that opens saved states, and answers whether it was kept. */
  saveState(key: SavedStateKey, name: string, value: unknown): Promise<boolean>;
  /** The saved state of that name, or `undefined` when there is none that opens. */
  savedState(key: SavedStateKey, name: string): Promise<unknown>;
  /** Writes what `change` makes of the saved state, in the one transaction that reads it; undefined leaves it. */
  changeState(key: SavedStateKey, name: string, change: (value: unknown) => unknown): Promise<void>;
  /** Deletes the saved state of that name. */
  dropState(name: string): Promise<void>;
}

const emptied = (db: IDBDatabase): Promise<void> => {
  const stores = [...db.objectStoreNames];
  if (stores.length === 0) return Promise.resolve();
  return runTransaction<void>(db, stores, 'readwrite', {}, ({ store, done }) => {
    for (const name of stores) store(name).clear();
    done();
  });
};

/** Lets go of the files this origin can download again. */
const downloadsGone = async (): Promise<void> => {
  await Promise.all((await caches.keys()).map((downloaded) => caches.delete(downloaded)));
};

/** The cache database, opened when it is first used and again when the browser takes it away. */
export class WalletCache {
  readonly #factory: () => IDBFactory;
  readonly #stores: readonly string[];
  #opening: Promise<IDBDatabase> | null = null;
  #closed = false;

  constructor(factory: () => IDBFactory, stores: readonly string[]) {
    this.#factory = factory;
    this.#stores = [CHECKPOINTS, ...stores];
    if (new Set(this.#stores).size !== this.#stores.length) throw new TypeError('two cache stores have one name');
  }

  /** The rows of one wallet, or of the browser or the page. */
  of(id: string): CacheOfOne {
    const bound = (name: string) => JSON.stringify([CHECKPOINTS, id, name]);
    const step: CacheOfOne['step'] = (stores, mode, act) =>
      this.#run(stores, mode, ({ store, read, done }) => {
        act({
          read,
          done,
          rows: (name) => ({
            get: (key) => store(name).get([id, key]),
            put: (value, key) => void store(name).put(value, [id, key]),
            delete: (key) => void store(name).delete([id, key])
          })
        });
      });
    return {
      step,
      saveState: async (key, name, value) => {
        const kept = await step<true>([CHECKPOINTS], 'readwrite', ({ rows, done }) => {
          rows(CHECKPOINTS).put(sealRow(key, bound(name), value), name);
          done(true);
        });
        return kept === true;
      },
      savedState: (key, name) =>
        step<unknown>([CHECKPOINTS], 'readonly', ({ rows, read, done }) => {
          read(rows(CHECKPOINTS).get(name), (row) => {
            done(row === undefined ? undefined : openRow(key, bound(name), row));
          });
        }),
      changeState: async (key, name, change) => {
        await step<void>([CHECKPOINTS], 'readwrite', ({ rows, read, done }) => {
          read(rows(CHECKPOINTS).get(name), (row) => {
            const value = row === undefined ? undefined : change(openRow(key, bound(name), row));
            if (value !== undefined) rows(CHECKPOINTS).put(sealRow(key, bound(name), value), name);
            done();
          });
        });
      },
      dropState: async (name) => {
        await step<void>([CHECKPOINTS], 'readwrite', ({ rows, done }) => {
          rows(CHECKPOINTS).delete(name);
          done();
        });
      }
    };
  }

  /** Removes every cached row of one id. */
  async forget(id: string): Promise<void> {
    await this.#run<void>(this.#stores, 'readwrite', ({ store, done }) => {
      for (const name of this.#stores) store(name).delete(keysUnder([id]));
      done();
    });
  }

  /** Removes the rows of every id that is not among `held`. */
  async keepOnly(held: readonly string[]): Promise<void> {
    await this.#run<void>(this.#stores, 'readwrite', ({ store, read, done }) => {
      for (const name of this.#stores)
        read(store(name).openKeyCursor(), (at) => {
          if (at === null || !Array.isArray(at.key)) return;
          const id: unknown = at.key[0];
          if (typeof id !== 'string') return;
          if (!held.includes(id)) store(name).delete(keysUnder([id]));
          at.continue([id, []]);
        });
      done();
    });
  }

  /** Empties every cache, and what this origin keeps of files it can download again, so that a record can be written. */
  async makeRoom(): Promise<void> {
    await this.#attempt(async () => {
      if (typeof caches !== 'undefined') await withinLimit(downloadsGone());
    });
    await this.#attempt(async () => emptied(await withinLimit(this.#connection())));
  }

  /** Lets go of the database, for good. */
  close(): void {
    this.#closed = true;
    this.#opening?.then(
      (db) => {
        db.close();
      },
      () => {
        // It never opened, so there is nothing to close.
      }
    );
    this.#opening = null;
  }

  async #attempt<T>(act: () => Promise<T>): Promise<T | undefined> {
    try {
      return await act();
    } catch (cause) {
      if (!this.#closed) console.warn('A cached copy was not read or kept. It is made again when it is needed.', cause);
      return undefined;
    }
  }

  #run<T>(stores: readonly string[], mode: IDBTransactionMode, act: (step: Step<T>) => void): Promise<T | undefined> {
    return this.#attempt(async () => runTransaction(await withinLimit(this.#connection()), stores, mode, {}, act));
  }

  #connection(): Promise<IDBDatabase> {
    this.#opening ??= this.#open().catch((cause: unknown) => {
      this.#opening = null;
      throw cause;
    });
    return this.#opening;
  }

  async #open(): Promise<IDBDatabase> {
    const missing = (db: IDBDatabase) => this.#stores.filter((name) => !db.objectStoreNames.contains(name));
    const opening = {
      name: NAME,
      upgrade: (db: IDBDatabase) => {
        for (const name of missing(db)) db.createObjectStore(name);
      },
      lost: () => {
        this.#opening = null;
      }
    };
    const db = await openDatabase(this.#factory, opening);
    if (missing(db).length === 0) return db;
    // When a product names a store the database lacks, the store is added by raising the database's version.
    const version = db.version + 1;
    db.close();
    return openDatabase(this.#factory, { ...opening, version });
  }
}

/** The browser's own database, asked for at each use because a browser may refuse even its name. */
const browserFactory = (): IDBFactory => indexedDB;

/** The cache alone, for code that runs where there is no page and is handed one saved state's key. */
export const openWalletCache = (stores: readonly string[] = [], factory: () => IDBFactory = browserFactory) =>
  new WalletCache(factory, stores);
