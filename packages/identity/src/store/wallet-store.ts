/** The wallet's one store: the wallets of this browser and their records, read and changed here and nowhere else. */
import type { Secret } from '../keys/derivation.js';
import type { Passkey } from '../passkey/verify.js';
import { isFields } from '../value-checks.js';
import { type CacheOfOne, openWalletCache, type WalletCache } from './cache.js';
import {
  type Lost,
  openDatabase,
  refusalOf,
  runTransaction,
  type Step,
  StorageError,
  withinLimit
} from './database.js';
import { type Kind, WalletKinds } from './kinds.js';
import { land, type Landing, type ReadyToLand, refuseAnotherRoot, type StillHeld } from './landing.js';
import {
  allOf,
  BY_UNTIL,
  dropRows,
  findRows,
  type FoundRow,
  meetAll,
  type Met,
  type Named,
  OF_THE_BROWSER,
  OF_THE_PAGE,
  type Owner,
  readAll,
  RECORDS,
  refuseNewer,
  type RowToKeep,
  WALLETS,
  wasRead,
  writeRow
} from './record-row.js';
import type { RecordsKey } from './seal-row.js';
import { forgot, forgottenIn, openWalletChannel } from './wallet-channel.js';
import {
  heldStill,
  isNewer,
  listed,
  type ListedWallet,
  newerRow,
  newlySealed,
  noWallet,
  openedRoot,
  passkeyParted,
  passkeyWhole,
  recordsKeyFrom,
  ROW_VERSION,
  walletIdOf,
  withPasskey
} from './wallet-row.js';

const NAME = 'midnight-wallet';
const VERSION = 1;
/** A write is told as kept only once it is on the disk. */
const KEPT: IDBTransactionOptions = { durability: 'strict' };

/** What a product declares when it opens the store. */
export interface StoreOptions {
  /** The product's own kinds of record, beside the wallet's. */
  readonly kinds: readonly Kind[];
  /** The names of the product's own cache stores. */
  readonly cacheStores: readonly string[];
  readonly factory?: () => IDBFactory;
}

/** How the store stands, for a screen to draw. */
export interface Standing {
  readonly state: 'opening' | 'open' | 'closed';
  /** Why it is closed. */
  readonly error: StorageError | null;
  /**
   * Wallets open in this tab that are no longer in this browser, though this tab heard of no forget: it may hold the
   * last copy.
   */
  readonly gone: readonly string[];
  /** Wallets another tab forgot: this tab drops every copy of their roots at once. */
  readonly forgotten: readonly string[];
}

/** What a change decides from the rows as they are. It may be asked twice, so it does nothing but answer. */
export interface Decided<T> {
  readonly put?: readonly RowToKeep[];
  readonly drop?: readonly Named[];
  readonly answer: T;
}

/** What a write is worth. */
export interface Worth {
  /**
   * For a write that can be done without. On a full disk it is refused at once, and no saved balance or proving key is
   * deleted to make room for it.
   */
  readonly onlyIfThereIsRoom: boolean;
}

/** The records of one wallet, of the browser or of a page. */
export interface RecordsOfOne {
  readonly id: string;
  readonly cache: CacheOfOne;
  /** The rows of a drawn kind from memory, the same array until they change; null when they are not read. */
  drawn(kind: Kind): readonly FoundRow[] | null;
  /** Reads rows from the store, one answer for each name. @throws StorageError */
  read(names: readonly Named[]): Promise<readonly (readonly FoundRow[])[]>;
  /**
   * Reads the named rows and writes what `decide` answers, in one transaction; only a named row may be written or dropped.
   *
   * @throws StorageError with nothing written, or what `decide` threw.
   */
  change<T>(
    names: readonly Named[],
    decide: (found: readonly (readonly FoundRow[])[]) => Decided<T>,
    worth?: Worth
  ): Promise<T>;
}

type Touched = readonly (readonly [id: string, kind: string])[];

/** What a transaction read back of what it touched, given to memory once it is complete. */
interface Fresh {
  wallets: ReadonlyMap<string, unknown>;
  readonly rows: { readonly id: string; readonly kind: Kind; readonly found: readonly FoundRow[] }[];
}

interface Held {
  readonly key: RecordsKey;
  readonly wallet: ListedWallet;
}

const memoryKey = (id: string, kind: Kind): string => JSON.stringify([id, kind.name]);

const isTouched = (x: unknown): x is Touched =>
  Array.isArray(x) && x.every((t) => Array.isArray(t) && typeof t[0] === 'string' && typeof t[1] === 'string');

/** The store of one page. Reads made while drawing come from memory, which changes only after a transaction completes. */
export class WalletStore {
  readonly #factory: () => IDBFactory;
  readonly #kinds: ReadonlyMap<string, Kind>;
  readonly #cache: WalletCache;
  readonly #channel = openWalletChannel();
  readonly #listeners = new Set<() => void>();
  /** The wallets open in this tab. */
  readonly #held = new Map<string, Held>();
  readonly #memory = new Map<string, readonly FoundRow[]>();
  #connection: Promise<IDBDatabase> | null = null;
  #ready: Promise<void> | null = null;
  #closed = false;
  /** Why no connection is opened again: an update, or data taken away while a wallet is open here. */
  #cutOff: StorageError | null = null;
  #listed: readonly ListedWallet[] = Object.freeze([]);
  #standing: Standing = Object.freeze({ state: 'opening', error: null, gone: [], forgotten: [] });

  constructor({ kinds, cacheStores, factory = () => indexedDB }: StoreOptions) {
    const all: readonly Kind[] = [...Object.values(WalletKinds), ...kinds];
    this.#kinds = new Map(all.map((kind) => [kind.name, kind]));
    if (this.#kinds.size !== all.length) throw new TypeError('two kinds of record have one name');
    this.#factory = factory;
    this.#cache = openWalletCache(cacheStores, factory);
    this.#channel.onmessage = ({ data }: MessageEvent<unknown>) => {
      this.#heard(data);
    };
    this.ready().catch(() => {
      // It is in `standing`, for the screen, and `ready` says it again to whoever waits.
    });
  }

  /** For `useSyncExternalStore`, with `wallets`, `standing` or `drawn` as its snapshot. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  readonly standing = (): Standing => this.#standing;

  /** Every kind of record that this page declares. */
  get kinds(): readonly Kind[] {
    return [...this.#kinds.values()];
  }

  /** The wallets of this browser, oldest first. */
  readonly wallets = (): readonly ListedWallet[] => this.#listed;

  /**
   * The passkeys that open a wallet, each with what its sign-ins left. For a wallet open in this tab they are still
   * known after its data is gone from the browser.
   */
  passkeysOf(id: string): readonly Passkey[] {
    const wallet = this.#held.get(id)?.wallet ?? this.#listed.find((w) => w.id === id);
    const uses = this.of(id).drawn(WalletKinds.passkeyUse) ?? [];
    return (wallet?.passkeys ?? []).map((kept) => {
      const use = uses.find((row) => row.sub[0] === kept.credentialId);
      return passkeyWhole(kept, use?.whole === true ? use.value : undefined);
    });
  }

  /** Resolves once the store is open and read. Asked again after a refusal, it tries again. @throws StorageError */
  ready(): Promise<void> {
    this.#ready ??= withinLimit(this.#start()).catch((cause: unknown) => {
      this.#ready = null;
      const error = refusalOf(cause);
      this.#stand({ state: 'closed', error });
      throw error;
    });
    return this.#ready;
  }

  of(id: string): RecordsOfOne {
    return {
      id,
      cache: this.#cache.of(id),
      drawn: (kind) => this.#memory.get(memoryKey(id, kind)) ?? null,
      read: (names) => this.#read(id, names),
      change: (names, decide, worth) => this.#change(id, names, decide, worth)
    };
  }

  async #read(id: string, names: readonly Named[]): Promise<readonly (readonly FoundRow[])[]> {
    this.#refuseUnknown(names);
    return this.#noticing(id, () =>
      this.#transaction<readonly (readonly FoundRow[])[]>('readonly', (step) => {
        this.#whenHere(step, id, () => {
          findRows(step, this.#owner(id), names, step.done);
        });
      })
    );
  }

  async #change<T>(
    id: string,
    names: readonly Named[],
    decide: (found: readonly (readonly FoundRow[])[]) => Decided<T>,
    worth?: Worth
  ): Promise<T> {
    this.#refuseUnknown(names);
    const touched: Touched = [...new Set(names.map(({ kind }) => kind.name))].map((kind) => [id, kind]);
    return this.#noticing(id, () =>
      this.#changing<T>(
        touched,
        (step, finished) => {
          const owner = this.#owner(id);
          this.#whenHere(step, id, () => {
            findRows(step, owner, names, (found) => {
              for (const rows of found) refuseNewer(rows);
              const { put = [], drop = [], answer } = decide(found);
              if (![...put, ...drop].every((name) => wasRead(owner, names, name)))
                throw new TypeError('a change may write only the rows it read');
              for (const name of drop) dropRows(step, owner, name);
              for (const row of put) writeRow(step, owner, row);
              finished(answer);
            });
          });
        },
        worth
      )
    );
  }

  /**
   * Keeps a wallet and its records, whole or not at all, and leaves it open in this tab; its id is the answer. Landed again
   * after its data was taken away, it brings back its passkeys and every record this tab still holds.
   */
  async landWallet(landing: Landing): Promise<string> {
    const id = walletIdOf(landing.root);
    const owner: Owner = { id, key: recordsKeyFrom(landing.root) };
    this.#refuseUnknown(landing.records ?? []);
    const wasGone = this.#standing.gone.includes(id) || this.#cutOff?.code === 'gone';
    const sealed = await newlySealed(landing.root, id);
    const touched: Touched = [...this.#drawnOf(id), [OF_THE_BROWSER, WalletKinds.openLast.name]];
    for (let landed = false; !landed;) {
      if (this.#held.has(id) && this.#cutOff?.code === 'gone') this.#cutOff = null;
      const before = await this.#walletRow(id);
      await refuseAnotherRoot(before, id, landing.root);
      // Asked at each turn: a forget heard since the last one has emptied it.
      const ready: ReadyToLand = { landing, owner, sealed, before, still: this.#stillHeld(id), wasGone };
      landed = await this.#changing<boolean>(
        touched,
        (step, finished) => {
          land(step, ready, finished);
        },
        undefined,
        owner
      );
    }
    return id;
  }

  /**
   * Takes rows from elsewhere into an open wallet, all or none, and tells how each met what is here, by its kind's own rule.
   *
   * @throws StorageError with nothing changed.
   */
  async takeRows(id: string, rows: readonly RowToKeep[]): Promise<readonly Met[]> {
    this.#refuseUnknown(rows);
    return this.#noticing(id, () => this.#putBack(id, rows));
  }

  /**
   * Opens a wallet's root and leaves the wallet open in this tab. It only reads, and it makes no key.
   *
   * @throws StorageError `gone`, `newer`, `damaged`, or `unopenable` when its key is missing or not its own.
   */
  async openRoot(id: string): Promise<Secret> {
    const row = await this.#noticing(id, async () => {
      const found = await this.#walletRow(id);
      if (found === undefined) throw noWallet();
      return found;
    });
    const root = await openedRoot(row, id).catch(async (cause: unknown) => {
      // The row is not what it was listed as, so the list is read again for the screen that says why.
      await this.#refresh([]).catch(this.#report);
      throw cause;
    });
    if (walletIdOf(root) !== id)
      throw new StorageError('damaged', 'The wallet kept in this browser is not the one its record names.');
    const key = recordsKeyFrom(root);
    if (this.#standing.forgotten.includes(id)) throw noWallet();
    const was = this.#held.get(id)?.wallet;
    const now = listed(id, row);
    this.#held.set(id, { key, wallet: was === undefined ? now : heldStill(was, now) });
    try {
      await this.#refresh(this.#drawnOf(id));
    } catch (cause) {
      this.#report(cause); // The wallet opens without what its screens draw: `drawn` then answers null, never none.
    }
    return root;
  }

  /**
   * Closes a wallet in this tab: its key and its sealed records leave memory. One that is `gone` stays as it is, since this
   * tab may hold the last copy.
   */
  closeRoot(id: string): void {
    if (this.#standing.gone.includes(id)) return;
    this.#letGo(id);
    for (const kind of this.#kinds.values()) if (kind.kept !== 'clear') this.#memory.delete(memoryKey(id, kind));
    this.#stand({});
  }

  /**
   * Answers a function that closes the wallet as it is open now. If the wallet is opened again before that function is
   * called, it stays open. If it was found `gone` meanwhile, it is closed too, since whoever calls this has left it.
   */
  closerOf(id: string): () => void {
    const key = this.#held.get(id)?.key;
    return () => {
      if (key === undefined || this.#held.get(id)?.key !== key) return;
      if (this.#standing.gone.includes(id)) this.#dropped(id);
      else this.closeRoot(id);
    };
  }

  /**
   * Adds a passkey just made, on the wallet's row as it is; its root and key are not touched. Never for an unlock: what a
   * sign-in changes is saved through `change`, on `passkeyUse` alone.
   */
  async keepPasskey(id: string, passkey: Passkey): Promise<void> {
    const { kept, use } = passkeyParted(passkey);
    const row = { kind: WalletKinds.passkeyUse, sub: [kept.credentialId], value: use };
    await this.#noticing(id, () =>
      this.#changing<void>([[id, WalletKinds.passkeyUse.name]], (step, finished) => {
        this.#whenHere(step, id, (wallet) => {
          if (isNewer(wallet, ROW_VERSION)) throw newerRow();
          if (!isFields(wallet)) throw new StorageError('damaged', 'The wallet kept in this browser cannot be read.');
          step.store(WALLETS).put({ ...wallet, passkeys: withPasskey(wallet.passkeys, kept) }, id);
          findRows(step, this.#owner(id), [row], ([there]) => {
            refuseNewer(there ?? []);
            writeRow(step, this.#owner(id), row);
            finished();
          });
        });
      })
    );
  }

  /**
   * Takes a wallet out of this browser and tells every tab to drop its root. What money still hangs on stays sealed; a row
   * that a newer version wrote refuses the whole of it.
   */
  async forgetWallet(id: string): Promise<void> {
    const last = { kind: WalletKinds.openLast };
    const browser = this.#owner(OF_THE_BROWSER);
    await this.#transaction<void>('readwrite', (step) => {
      readAll(step, WALLETS, IDBKeyRange.only(id), ([wallet]) => {
        if (isNewer(wallet?.[1], ROW_VERSION)) throw newerRow();
        readAll(step, RECORDS, allOf(id), (rows) => {
          for (const [key, row] of rows) this.#forgetRow(step, key, row);
          step.store(WALLETS).delete(id);
          findRows(step, browser, [last], ([open]) => {
            if (open?.some((row) => row.whole && row.value === id)) dropRows(step, browser, last);
            step.done();
          });
        });
      });
    });
    this.#channel.postMessage(forgot(id));
    this.#dropped(id);
    // The root is dropped now, whatever another tab does with the cache.
    void this.#cache.forget(id);
  }

  #forgetRow(step: Step<void>, key: unknown, row: unknown): void {
    const name: unknown = Array.isArray(key) ? key[1] : undefined;
    const kind = typeof name === 'string' ? this.#kinds.get(name) : undefined;
    if (kind === undefined || isNewer(row, kind.version)) throw newerRow();
    const until = isFields(row) && typeof row.until === 'number' ? row.until : null;
    const stays = kind.atForget === 'stays' || (kind.atForget === 'until-its-day' && (until ?? 0) > Date.now());
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- it was read from this store as a key
    if (!stays) step.store(RECORDS).delete(key as IDBValidKey);
  }

  /** Whether the browser has agreed not to clear this site's data by itself. */
  async isPersisted(): Promise<boolean> {
    return navigator.storage.persisted();
  }

  /** Asks the browser not to clear this site's data by itself, and answers whether it agreed. */
  async askToPersist(): Promise<boolean> {
    return navigator.storage.persist();
  }

  /** For tests and the browser drive: lets go of the databases for good. A write that completes after it is told as refused. */
  close(): void {
    this.#closed = true;
    this.#channel.close();
    this.#cutOff ??= refusalOf(new Error('the store was closed'));
    this.#connection?.then(
      (db) => {
        db.close();
      },
      () => {
        // It never opened, so there is nothing to close.
      }
    );
    this.#cache.close();
  }

  /** Says in the console why a step that nobody waits for did not finish; a store that was closed has none left. */
  readonly #report = (cause: unknown): void => {
    if (!this.#closed) console.warn('The wallet did not finish a step that it can do without.', cause);
  };

  async #start(): Promise<void> {
    const ids = await this.#transaction<readonly string[]>('readonly', ({ store, read, done }) => {
      read(store(WALLETS).getAllKeys(), (keys) => {
        done(keys.filter((key) => typeof key === 'string'));
      });
    });
    await this.#refresh([OF_THE_BROWSER, OF_THE_PAGE, ...ids].flatMap((id) => this.#drawnOf(id)));
    this.#stand({ state: 'open', error: null });
    void this.#tidy().catch(this.#report);
  }

  /** Removes what outlived its wallet here: rows past their day, and cached rows. */
  async #tidy(): Promise<void> {
    const held = await this.#transaction<readonly string[]>('readwrite', ({ store, read, done }) => {
      read(store(WALLETS).getAllKeys(), (keys) => {
        const ids = [OF_THE_BROWSER, OF_THE_PAGE, ...keys.filter((key) => typeof key === 'string')];
        read(store(RECORDS).index(BY_UNTIL).openCursor(IDBKeyRange.upperBound(Date.now())), (at) => {
          if (at === null) return;
          const id = Array.isArray(at.primaryKey) ? at.primaryKey[0] : undefined;
          if (typeof id !== 'string' || !ids.includes(id)) at.delete();
          at.continue();
        });
        done(ids);
      });
    });
    await this.#cache.keepOnly(held);
  }

  #connect(): Promise<IDBDatabase> {
    if (this.#cutOff !== null) return Promise.reject(this.#cutOff);
    if (this.#connection !== null) return this.#connection;
    const opening = openDatabase(this.#factory, {
      name: NAME,
      version: VERSION,
      upgrade: (db) => {
        db.createObjectStore(WALLETS);
        db.createObjectStore(RECORDS).createIndex(BY_UNTIL, BY_UNTIL);
      },
      lost: (how) => {
        this.#lost(how);
      }
    });
    this.#connection = opening;
    opening.then(
      () => {
        // It came after the person was told to wait: it is used as it is, and the screen moves on.
        if (this.#standing.state === 'closed') this.#start().catch(this.#report);
      },
      () => {
        this.#connection = null;
      }
    );
    return opening;
  }

  #lost(how: Lost): void {
    this.#connection = null;
    if (how === 'updated') {
      this.#ready = null;
      this.#cutOff = new StorageError('newer', 'This wallet was updated. Reload.');
      this.#stand({ state: 'closed', error: this.#cutOff });
    } else if (this.#held.size === 0) {
      this.#start().catch(this.#report);
    } else if (how === 'closed') {
      this.#lookAgain();
    } else {
      this.#cutOff = noWallet();
      this.#stand({ gone: [...this.#held.keys()] });
    }
  }

  /**
   * Opens what is there and makes nothing; whoever reads or writes meanwhile waits for it. What this tab holds goes back, as
   * another tab may have kept the wallet again after a clearing.
   */
  #lookAgain(): void {
    const before = [...this.#held.keys()].map((id) => [id, this.#stillHeld(id)] as const);
    const opening = openDatabase(this.#factory, {
      name: NAME,
      version: VERSION,
      lost: (how) => {
        this.#lost(how);
      }
    }).catch((cause: unknown) => {
      this.#lost('deleted');
      throw this.#cutOff ?? refusalOf(cause);
    });
    this.#connection = opening;
    opening
      .then(async () => {
        for (const [id, still] of before)
          if (still !== null) await this.#noticing(id, () => this.#putBack(id, still.rows));
      })
      .catch(this.#report);
  }

  /** Runs `act`, and where it finds an open wallet missing says so for the screen. */
  async #noticing<T>(id: string, act: () => Promise<T>): Promise<T> {
    try {
      return await act();
    } catch (cause) {
      if (this.#cutOff !== null) throw this.#cutOff;
      const { gone } = this.#standing;
      if (cause instanceof StorageError && cause.code === 'gone' && this.#held.has(id) && !gone.includes(id))
        this.#stand({ gone: [...gone, id] });
      throw cause;
    }
  }

  #letGo(id: string): void {
    this.#held.delete(id);
    if (this.#held.size > 0 || this.#cutOff?.code !== 'gone') return;
    this.#cutOff = null;
    this.#start().catch(this.#report);
  }

  /**
   * Runs a transaction over both stores. If there is no space, the caches are emptied and the write is tried once more,
   * unless `worth` says that it can be done without.
   */
  async #transaction<T>(mode: IDBTransactionMode, act: (step: Step<T>) => void, worth?: Worth): Promise<T> {
    const run = async () => runTransaction(await withinLimit(this.#connect()), [WALLETS, RECORDS], mode, KEPT, act);
    try {
      return await run();
    } catch (cause) {
      if (!(cause instanceof StorageError) || cause.code !== 'full' || worth?.onlyIfThereIsRoom === true) throw cause;
      await this.#cache.makeRoom();
      return run();
    }
  }

  /** A write that reads back what it touched, gives it to memory once complete, and tells the other tabs. */
  async #changing<T>(
    touched: Touched,
    act: (step: Step<T>, finished: (answer: T) => void) => void,
    worth?: Worth,
    landing?: Owner
  ): Promise<T> {
    let fresh: Fresh = { wallets: new Map(), rows: [] };
    const answer = await this.#transaction<T>(
      'readwrite',
      (step) => {
        act(step, (given) => {
          fresh = this.#readBack(step, touched, landing);
          step.done(given);
        });
      },
      worth
    );
    const row = landing === undefined ? undefined : fresh.wallets.get(landing.id);
    if (landing?.key != null && answer === true)
      this.#held.set(landing.id, { key: landing.key, wallet: listed(landing.id, row) });
    this.#remember(fresh);
    this.#channel.postMessage({ touched });
    return answer;
  }

  async #refresh(touched: Touched): Promise<void> {
    let fresh: Fresh = { wallets: new Map(), rows: [] };
    await this.#transaction<void>('readonly', (step) => {
      fresh = this.#readBack(step, touched);
      step.done();
    });
    this.#remember(fresh);
  }

  #walletRow(id: string): Promise<unknown> {
    return this.#transaction<unknown>('readonly', ({ store, read, done }) => {
      read(store(WALLETS).get(id), done);
    });
  }

  /** Runs `then` with the wallet's row, or at once where the rows belong to no wallet. */
  #whenHere<T>({ store, read }: Step<T>, id: string, then: (row: unknown) => void): void {
    if (id === OF_THE_BROWSER || id === OF_THE_PAGE) {
      then(undefined);
      return;
    }
    read(store(WALLETS).get(id), (row) => {
      if (row === undefined) throw noWallet();
      then(row);
    });
  }

  #owner(id: string): Owner {
    return { id, key: this.#held.get(id)?.key ?? null };
  }

  #refuseUnknown(names: readonly Named[]): void {
    for (const { kind } of names)
      if (this.#kinds.get(kind.name) !== kind) throw new TypeError(`${kind.name} was not declared to the store`);
  }

  #drawnOf(id: string): Touched {
    return [...this.#kinds.values()].filter((kind) => kind.drawn).map((kind) => [id, kind.name]);
  }

  #readBack<T>(step: Step<T>, touched: Touched, landing?: Owner): Fresh {
    const fresh: Fresh = { wallets: new Map(), rows: [] };
    readAll(step, WALLETS, undefined, (wallets) => {
      fresh.wallets = new Map(wallets.map(([id, row]) => [String(id), row]));
    });
    for (const [id, name] of touched) {
      const kind = this.#kinds.get(name);
      const owner = landing?.id === id ? landing : this.#owner(id);
      if (kind === undefined || !kind.drawn || (kind.kept === 'sealed' && owner.key === null)) continue;
      findRows(step, owner, [{ kind, under: [] }], ([found]) => {
        fresh.rows.push({ id, kind, found: found ?? [] });
      });
    }
    return fresh;
  }

  /** Takes what a complete transaction read. An open wallet that is missing keeps its part of memory as it was. */
  #remember({ wallets, rows }: Fresh): void {
    const cutOff = this.#cutOff !== null;
    if (cutOff && this.#cutOff?.code !== 'gone') return;
    const back = this.#standing.gone.filter((id) => wallets.has(id)).map((id) => [id, this.#stillHeld(id)] as const);
    const gone = [...this.#held.keys()].filter((id) => !wallets.has(id));
    for (const [id, held] of this.#held)
      if (wallets.has(id)) this.#held.set(id, { ...held, wallet: heldStill(held.wallet, listed(id, wallets.get(id))) });
    for (const { id, kind, found } of rows) {
      if (gone.includes(id) || (cutOff && !this.#held.has(id))) continue;
      const here = wallets.has(id) || id === OF_THE_BROWSER || id === OF_THE_PAGE;
      if (here && (kind.kept !== 'sealed' || this.#held.has(id))) this.#memory.set(memoryKey(id, kind), found);
      else this.#memory.delete(memoryKey(id, kind));
    }
    // This was read before the data was taken away: the rows are worth keeping in memory, and the list says nothing of
    // what is here now.
    if (cutOff) return;
    this.#listed = Object.freeze(
      [
        ...[...wallets].map(([id, row]) => listed(id, row)),
        ...gone.map((id) => this.#held.get(id)?.wallet).filter((w) => w !== undefined)
      ].sort((a, b) => (a.addedAt ?? 0) - (b.addedAt ?? 0))
    );
    const forgotten = this.#standing.forgotten.filter((id) => !wallets.has(id));
    this.#stand({ gone, forgotten });
    for (const [id, still] of back) if (still !== null) this.#putBack(id, still.rows).catch(this.#report);
  }

  /** Puts rows that this tab holds of a wallet beside what its store has: those it had found gone, or brought from elsewhere. */
  #putBack(id: string, rows: readonly RowToKeep[]): Promise<readonly Met[]> {
    const owner = this.#owner(id);
    return this.#changing<readonly Met[]>(this.#drawnOf(id), (step, finished) => {
      this.#whenHere(step, id, () => {
        meetAll(step, owner, rows, finished);
      });
    });
  }

  /** What this tab holds of a wallet that is open in it, or null. */
  #stillHeld(id: string): StillHeld | null {
    const held = this.#held.get(id);
    if (held === undefined) return null;
    const rows: RowToKeep[] = [...this.#kinds.values()].flatMap((kind) =>
      (this.#memory.get(memoryKey(id, kind)) ?? []).flatMap((row) =>
        row.whole ? [{ kind, stored: row.sub, value: row.value, until: row.until }] : []
      )
    );
    return { wallet: held.wallet, rows };
  }

  #stand(change: Partial<Standing>): void {
    this.#standing = Object.freeze({ ...this.#standing, ...change });
    for (const listener of this.#listeners) listener();
  }

  #heard(data: unknown): void {
    if (!isFields(data)) return;
    const gone = forgottenIn(data);
    if (gone !== null) {
      const forgotten = this.#standing.forgotten.filter((id) => id !== gone);
      this.#dropped(gone);
      this.#stand({ forgotten: [...forgotten, gone] });
      // The wallet may have come back before the forget was heard: its row then says so.
      if (this.#cutOff === null) this.#refresh(this.#drawnOf(gone)).catch(this.#report);
    } else if (isTouched(data.touched) && this.#cutOff === null) {
      this.#refresh(data.touched).catch(this.#report);
    }
  }

  /** Empties this tab of a wallet that is no longer in the browser: forgotten, or gone after its person left it. */
  #dropped(id: string): void {
    this.#letGo(id);
    for (const kind of this.#kinds.values()) this.#memory.delete(memoryKey(id, kind));
    this.#listed = Object.freeze(this.#listed.filter((wallet) => wallet.id !== id));
    this.#stand({ gone: this.#standing.gone.filter((g) => g !== id) });
  }
}

/** Opens the wallet's store, once for a page. It answers at once and is read when `ready` resolves. */
export const openWalletStore = (options: StoreOptions): WalletStore => new WalletStore(options);
