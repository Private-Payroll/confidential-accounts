/** A browser for tests: databases of its own that tabs share, which can be full, stopped, cleared or refused. */
import { forceCloseDatabase, IDBCursor, IDBFactory, IDBKeyRange } from 'fake-indexeddb';

import type { Passkey } from '../passkey/verify.js';
import { openWalletStore, type StoreOptions, type WalletStore } from './wallet-store.js';

/** How a test's browser is made to fail. */
export interface TestBrowser {
  readonly factory: IDBFactory;
  /** Opens a tab: a store of its own over this browser's databases. */
  tab(options?: Partial<StoreOptions>): WalletStore;
  /** Every write from now on is refused for want of space, until a store holding rows is emptied; `freed` ends it. */
  fill(until: 'emptied' | 'for-good' | 'freed'): void;
  /** Stops a tab inside a write of these stores, which stay held until what it answers is called. */
  stopATab(database: string, stores: readonly string[]): Promise<() => void>;
  /** Clears the site's data under every open tab, as the browser's own menu does. */
  clearSiteData(): Promise<void>;
  /** Closes every connection for a reason of the browser's own, with every row left whole. */
  closeConnections(): void;
  /** One request over one store, past the module. */
  raw<T>(
    database: string,
    store: string,
    mode: IDBTransactionMode,
    ask: (s: IDBObjectStore) => IDBRequest<T>
  ): Promise<T>;
  /** Closes every tab. */
  close(): void;
}

const settled = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.addEventListener('success', () => {
      resolve(request.result);
    });
    request.addEventListener('error', () => {
      reject(request.error ?? new Error('refused'));
    });
  });

/** Makes a browser with nothing in it. */
export function testBrowser(): TestBrowser {
  Object.assign(globalThis, { IDBKeyRange, IDBCursor });
  const factory = new IDBFactory();
  const open = new Set<IDBDatabase>();
  const tabs: WalletStore[] = [];
  let full: 'emptied' | 'for-good' | null = null;

  const refuseForSpace = (tx: IDBTransaction): void => {
    const objectStore = tx.objectStore.bind(tx);
    tx.objectStore = (name) => {
      const store = objectStore(name);
      const put = store.put.bind(store);
      const clear = store.clear.bind(store);
      store.put = (value: unknown, key?: IDBValidKey) => {
        const request = put(value, key);
        if (full !== null)
          request.addEventListener('success', () => {
            Object.defineProperty(tx, 'error', { value: new DOMException('', 'QuotaExceededError') });
            tx.abort();
          });
        return request;
      };
      store.clear = () => {
        const count = store.count();
        count.addEventListener('success', () => {
          if (full === 'emptied' && count.result > 0) full = null;
        });
        return clear();
      };
      return store;
    };
  };

  const openHere = factory.open.bind(factory);
  factory.open = (name, version) => {
    const request = openHere(name, version);
    request.addEventListener('success', () => {
      const db = request.result;
      open.add(db);
      const transaction = db.transaction.bind(db);
      db.transaction = (...args) => {
        const tx = transaction(...args);
        refuseForSpace(tx);
        return tx;
      };
    });
    return request;
  };

  const closeConnections = (): void => {
    // Its declared type asks for the class where it takes a connection.
    for (const db of open) Reflect.apply(forceCloseDatabase, undefined, [db]);
    open.clear();
  };

  return {
    factory,
    closeConnections,
    tab: (options = {}) => {
      const store = openWalletStore({ kinds: [], cacheStores: [], factory: () => factory, ...options });
      tabs.push(store);
      return store;
    },
    fill: (until) => {
      full = until === 'freed' ? null : until;
    },
    stopATab: async (database, stores) => {
      const db = await settled(openHere(database));
      const store = db.transaction([...stores], 'readwrite').objectStore(stores[0] ?? '');
      let stopped = true;
      const spin = (): void => {
        if (stopped) store.count().onsuccess = spin;
      };
      await new Promise<void>((resolve) => {
        store.count().onsuccess = () => {
          spin();
          resolve();
        };
      });
      return () => {
        stopped = false;
        db.close();
      };
    },
    clearSiteData: async () => {
      closeConnections();
      for (const { name } of await factory.databases())
        if (name !== undefined) await settled(factory.deleteDatabase(name));
    },
    raw: async (database, store, mode, ask) => {
      const db = await settled(openHere(database));
      try {
        return await settled(ask(db.transaction(store, mode).objectStore(store)));
      } finally {
        db.close();
      }
    },
    close: () => {
      for (const tab of tabs) tab.close();
    }
  };
}

/** A passkey as a ceremony answers it. */
export const testPasskey = (credentialId: string, over: Partial<Passkey> = {}): Passkey => ({
  credentialId,
  personHandle: 'person',
  publicKeySpki: new Uint8Array([1, 2, 3]),
  algorithm: -7,
  signCount: 0,
  provenBySignIn: false,
  rpId: 'localhost',
  syncsToACloud: true,
  backedUpNow: false,
  transports: ['internal'],
  ...over
});
