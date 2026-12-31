/** The one opener and the one transaction runner over the browser's IndexedDB, and what each of its refusals is called. */

/** How long a person waits on an opening or a transaction before being told that another tab holds the records. */
const LIMIT_MS = 5000;

/** Why the store refused. */
export type StorageFailure =
  /** What is kept is whole, and the key that opens it is missing or does not open it. */
  | 'unopenable'
  /** What is kept cannot be read as a record. */
  | 'damaged'
  /** What is kept was written by a newer version of the wallet, so nothing here writes over it. */
  | 'newer'
  /** The browser has no space left, and nothing was written. */
  | 'full'
  /** The wallet asked for is not in this browser. */
  | 'gone'
  /** Another tab has stopped and holds the records; nothing was written. */
  | 'held-up'
  /** The browser refused to open or keep its records. */
  | 'refused'
  /** A wallet the screen did not know of is here, so no new one was kept. */
  | 'unseen'
  /** No passkey would open the wallet, so it was not kept. */
  | 'no-passkey';

/** Why a stored record could not be read or kept. Read `code`, never the message, which is for a person. */
export class StorageError extends Error {
  readonly code: StorageFailure;
  constructor(code: StorageFailure, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'StorageError';
    this.code = code;
  }
}

const nameOf = (cause: unknown): string => (cause instanceof Error || cause instanceof DOMException ? cause.name : '');

/** The refusal the browser's own error stands for, told by the error's name. */
export function refusalOf(cause: unknown): StorageError {
  if (cause instanceof StorageError) return cause;
  switch (nameOf(cause)) {
    case 'QuotaExceededError':
      return new StorageError('full', 'This browser is out of space. Nothing was saved.', { cause });
    case 'VersionError':
      return new StorageError('newer', 'A newer version of this wallet has been used here. Update this wallet.', {
        cause
      });
    default:
      return new StorageError('refused', 'The browser refused to open or keep its records. Nothing was saved.', {
        cause
      });
  }
}

const heldUp = (): StorageError => new StorageError('held-up', 'Another tab has stopped and holds the records.');

/** Answers as `waited` does, or refuses as `held-up` at the limit; what comes later is left to whoever holds `waited`. */
export async function withinLimit<T>(waited: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(heldUp());
    }, LIMIT_MS);
  });
  try {
    return await Promise.race([waited, limit]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Why a connection closed: a newer version of the wallet is opening, the database is being deleted, or the browser ended it
 * for a reason it does not give, which may be a clearing or a fault that left every row whole.
 */
export type Lost = 'updated' | 'deleted' | 'closed';

/** What to open, how to make its stores, and who is told when the browser takes the connection away. */
export interface Opening {
  readonly name: string;
  /** Left out, the version that is there. */
  readonly version?: number;
  /** Left out, a database that is not there is refused and not made. */
  readonly upgrade?: (db: IDBDatabase) => void;
  readonly lost?: (how: Lost) => void;
}

/** @throws StorageError when the browser refuses. It waits for as long as another tab holds the database. */
export async function openDatabase(
  factory: () => IDBFactory,
  { name, version, upgrade, lost }: Opening
): Promise<IDBDatabase> {
  try {
    return await new Promise<IDBDatabase>((resolve, reject) => {
      const asked = factory().open(name, version);
      asked.onupgradeneeded = () => {
        if (upgrade === undefined) asked.transaction?.abort();
        else upgrade(asked.result);
      };
      asked.onerror = () => {
        reject(refusalOf(asked.error));
      };
      asked.onsuccess = () => {
        const db = asked.result;
        db.onversionchange = (change) => {
          db.close();
          lost?.(change.newVersion === null ? 'deleted' : 'updated');
        };
        db.onclose = () => lost?.('closed');
        resolve(db);
      };
    });
  } catch (cause) {
    throw refusalOf(cause);
  }
}

/** What a transaction's own code is handed. */
export interface Step<T> {
  store(name: string): IDBObjectStore;
  /** Runs `use` on each success of a request; what `use` throws undoes the transaction and is what the caller gets. */
  read<V>(request: IDBRequest<V>, use: (found: V) => void): void;
  /** Sets the answer, given only once the whole transaction is kept. */
  done(answer: T): void;
}

/**
 * Runs `act` in one transaction and answers once it is complete. At the limit it is aborted, and refused as `held-up` only
 * when the browser says it was; one that has begun to complete is waited for, and its own end is believed.
 *
 * @throws StorageError with nothing written, or what `act` threw.
 */
export function runTransaction<T>(
  db: IDBDatabase,
  stores: readonly string[],
  mode: IDBTransactionMode,
  options: IDBTransactionOptions,
  act: (step: Step<T>) => void
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction([...stores], mode, options);
    } catch (cause) {
      reject(refusalOf(cause));
      return;
    }
    let answer: { readonly given: T } | undefined;
    let why: unknown;
    const stop = (reason: unknown) => {
      try {
        tx.abort();
        why ??= reason;
      } catch {
        // It has begun to complete or to abort: whichever event comes decides.
      }
    };
    const timer = setTimeout(() => {
      stop(heldUp());
    }, LIMIT_MS);
    const guarded = (run: () => void) => {
      try {
        run();
      } catch (thrown) {
        stop(thrown);
      }
    };
    tx.oncomplete = () => {
      clearTimeout(timer);
      if (answer === undefined) reject(new TypeError('a transaction ended without an answer'));
      else resolve(answer.given);
    };
    tx.onabort = () => {
      clearTimeout(timer);
      reject(why ?? refusalOf(tx.error));
    };
    guarded(() => {
      act({
        store: (name) => tx.objectStore(name),
        read: (request, use) => {
          request.onsuccess = () => {
            guarded(() => {
              use(request.result);
            });
          };
        },
        done: (given) => {
          answer = { given };
        }
      });
    });
  });
}

/** Every key that starts with `parts`, itself included: an array key sorts after every string in the same place. */
export const keysUnder = (parts: readonly IDBValidKey[]): IDBKeyRange =>
  IDBKeyRange.bound([...parts], [...parts, []], false, true);
