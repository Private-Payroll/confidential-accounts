/** A list read of vault records over one store per record, for the stores a test keeps in memory. */
import type { WireRecord } from '../midnight/sealed-record-wire.js';
import type { SealedPoolStore } from '../midnight/vault-pool.js';
import type { VaultRecordsKept } from './vault-records-route.js';

/** Each record asked, read as its own read reads it: the newest version alone, or every version. */
export const readEachOf =
  (of: (record: WireRecord) => SealedPoolStore): VaultRecordsKept['readEach'] =>
  (_company, asked) =>
    Promise.all(
      asked.map(async ({ vault, record, every }) => {
        if (every) return of(record).versions(vault);
        const newest = await of(record).get(vault);
        return newest === null ? [] : [{ version: newest.version, sealed: newest }];
      })
    );
