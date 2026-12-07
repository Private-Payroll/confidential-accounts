/** A list read of vault records over one store per record, for the stores a test keeps in memory. */
import type { VaultRecordsUnder, WireRecord } from '../midnight/sealed-record-wire.js';
import type { SealedPoolStore } from '../midnight/vault-pool.js';
import type { VaultRecordsKept } from './vault-records-route.js';

/** Each record asked, read as its own read reads it: the newest version alone, or every version. */
export const readEachOf =
  (of: (record: WireRecord) => SealedPoolStore): VaultRecordsUnder['readEach'] =>
  (asked) =>
    Promise.all(
      asked.map(async ({ vault, record, every }) => {
        if (every) return of(record).versions(vault);
        const newest = await of(record).get(vault);
        return newest === null ? [] : [{ version: newest.version, sealed: newest }];
      })
    );

/** The same stores under every company, as a test that keeps one company's records in memory hands them in. */
export const keptInMemory = (of: (record: WireRecord) => SealedPoolStore): VaultRecordsKept => ({
  under: () => ({ of, readEach: readEachOf(of) })
});
