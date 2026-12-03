/** Which network a database's store holds, written once and checked at every start, and the wirings that wrote it. */
import type { Sql, TransactionSql } from 'postgres';
import { z } from 'zod';

import { type Marked, type Provenance, provenanceOf } from '../core/provenance.js';

/** The database handle this needs: postgres.js's tagged template. */
export type StampSql = (
  strings: TemplateStringsArray,
  ...values: string[]
) => PromiseLike<readonly Record<string, unknown>[]>;

/** Whether the store already holds what a network's run keeps: a company, a person, a sign-in, or a sealed record. */
export async function storeHoldsRecords(sql: StampSql): Promise<boolean> {
  const rows = await sql`SELECT (EXISTS (SELECT 1 FROM companies) OR EXISTS (SELECT 1 FROM users)
    OR EXISTS (SELECT 1 FROM sessions) OR EXISTS (SELECT 1 FROM company_sealed_records)
    OR EXISTS (SELECT 1 FROM vault_sealed_records)) AS held`;
  return rows[0]?.held === true;
}

/** The network the store is stamped for, or null when it has never been stamped. */
export async function storeStamp(sql: StampSql): Promise<string | null> {
  const rows = await sql`SELECT network FROM store_network`;
  const network = rows[0]?.network;
  return typeof network === 'string' ? network : null;
}

/** What a start finds: the stamp the store carries afterwards, and whether an unstamped store held records. */
export interface StoreSeen {
  readonly stamped: string | null;
  readonly unstampedWithRecords: boolean;
}

/** What a reader finds, writing nothing: the stamp, and whether a store with none holds records. */
export async function storeSeen(sql: StampSql): Promise<StoreSeen> {
  const stamped = await storeStamp(sql);
  return { stamped, unstampedWithRecords: stamped === null && (await storeHoldsRecords(sql)) };
}

/**
 * Stamps an empty, unstamped store with `network` and answers what it is stamped for afterwards.
 * A store already stamped keeps its stamp; one holding records with no stamp is left for the refusal.
 */
export async function stampedFor(sql: StampSql, network: string): Promise<StoreSeen> {
  const before = await storeStamp(sql);
  if (before !== null) return { stamped: before, unstampedWithRecords: false };
  if (await storeHoldsRecords(sql)) return { stamped: null, unstampedWithRecords: true };
  await sql`INSERT INTO store_network (network) VALUES (${network}) ON CONFLICT (one_row) DO NOTHING`;
  return { stamped: await storeStamp(sql), unstampedWithRecords: false };
}

/** Null when a store seen as `seen` may be served by a service built for `network`; the refusal otherwise. */
export function refuseAStoreOfAnotherNetwork(seen: StoreSeen, network: string): string | null {
  const { stamped } = seen;
  if (stamped === network) return null;
  if (seen.unstampedWithRecords) {
    return (
      'THE DATABASE HOLDS RECORDS AND DOES NOT SAY WHICH NETWORK WROTE THEM.\n\n' +
      `  This service is built for "${network}", and the database it was handed already holds companies, people,\n` +
      '  sign-ins or sealed records written before it said which network its store holds. Serving it could show\n' +
      "  another network's companies against this chain. Nothing was started.\n" +
      `  What resolves it: hand the service an empty database for ${network} with every migration applied (RUN-WEB\n` +
      "  hands it the network's local database; a service started on its own takes the one DATABASE_URL names),\n" +
      `  then start again; it is stamped for ${network} the first time the service starts on it. The records in\n` +
      '  this database are left as they are.'
    );
  }
  if (stamped === null) {
    return (
      'THE DATABASE DOES NOT SAY WHICH NETWORK ITS STORE HOLDS.\n\n' +
      `  The service wrote "${network}" into it and could not read it back. Nothing was started.\n` +
      '  Run the database setup, which applies every migration and says what is wrong with the\n' +
      '  database, then start again.'
    );
  }
  return (
    "THE DATABASE HOLDS ANOTHER NETWORK'S STORE.\n\n" +
    `  It was first started on "${stamped}", and this service is built for "${network}". Serving it\n` +
    "  would show one network's companies while reading and writing another network's chain.\n" +
    '  Nothing was started.\n' +
    `  What resolves it: hand the service ${network}'s own database (RUN-WEB hands it the network's local database;\n` +
    '  a service started on its own takes the one DATABASE_URL names; a new database is stamped for\n' +
    `  ${network} the first time the service starts on it), or run the build for ${stamped}.`
  );
}

const wirings = z.array(z.object({ wirings: z.array(z.enum(['simulated', 'chain', 'unknown'])) }));

/** Notes, once, the wiring a record was written by (`unknown` when it names none), in the write that keeps the record. */
export const noteWriter = async (sql: TransactionSql, record: Marked): Promise<void> => {
  const seen = provenanceOf(record);
  // Read first, so a wiring already noted never makes every company's writes queue on this one row.
  if ((await sql`SELECT 1 FROM store_written_by WHERE ${seen} = ANY(wirings)`).count > 0) return;
  await sql`
    INSERT INTO store_written_by (wirings) VALUES (ARRAY[${seen}]::text[])
    ON CONFLICT (one_row) DO UPDATE SET wirings = store_written_by.wirings || EXCLUDED.wirings
    WHERE NOT (${seen} = ANY(store_written_by.wirings))`;
};

/** The wirings that have written this store, `unknown` for a record that named none, in the order first seen. */
export const writtenBy = async (sql: Sql): Promise<Provenance[]> =>
  wirings.parse(await sql`SELECT wirings FROM store_written_by`)[0]?.wirings ?? [];
